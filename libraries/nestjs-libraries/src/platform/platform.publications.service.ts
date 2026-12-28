import { Injectable, Logger } from '@nestjs/common';
import { WorkflowNotFoundError } from '@temporalio/client';
import { TemporalService } from 'nestjs-temporal-core';
import {
  BadBody,
  RefreshToken,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import {
  MAX_LATE_MS,
  PlatformPublicationsRepository,
  Publication,
  Result,
} from '@gitroom/nestjs-libraries/platform/platform.publications.repository';
import {
  CHANNEL_DELETED_MESSAGE,
  INTERRUPTED_MESSAGE,
  NOT_SENT_MESSAGE,
  ORGANIZATION_PAUSED_MESSAGE,
  TOO_LATE_MESSAGE,
} from '@gitroom/nestjs-libraries/platform/platform.post.error';
import { runWithGate } from '@gitroom/nestjs-libraries/platform/platform.gate';
import { timer } from '@gitroom/helpers/utils/timer';

const workflowId = (publicationId: string) => `platform_${publicationId}`;

export type StepOutcome =
  | { status: 'over'; result: Result }
  // the network has it, or may have it: its provider can tell (checkPostStatus)
  | { status: 'pending' | 'ready'; pendingData: unknown }
  // nobody can tell if the network got it
  | { status: 'interrupted' };

// Thrown before a request that is not allowed anymore, up to `attempt`
class Refused extends Error {
  constructor(public result: Result) {
    super('error' in result ? result.error : '');
  }
}

export type Attempt = {
  id: string;
  runId: string;
  step: number;
  // when this step had to go out
  dueAt: Date;
  pendingData?: unknown;
};

// How the posts of Creatia go out. The posts of everybody else never get here.
//
// A post goes out once per publication (a row, see schema.prisma), and only
// the run that took the row asks the network for anything. The phase is
// written before asking: a run that dies while `preparing` can be repeated,
// one that dies while `sending` cannot, because nobody knows what it did.
@Injectable()
export class PlatformPublicationsService {
  private readonly _logger = new Logger(PlatformPublicationsService.name);

  constructor(
    private _repository: PlatformPublicationsRepository,
    private _temporalService: TemporalService
  ) {}

  isPlatform(organizationId: string) {
    return this._repository.isPlatform(organizationId);
  }

  change: PlatformPublicationsRepository['change'] = (...args) =>
    this._repository.change(...args);

  // Starts the ones whose time is close. Nothing else starts them: a change of
  // date is only a change of rows, and what this could not do while it was
  // down is still there when it comes back.
  async start() {
    const client = this._temporalService.client.getRawClient()!;
    for (const { id, dueAt, post } of await this._repository.toStart()) {
      try {
        await client.workflow.start('platformPostWorkflowV1', {
          workflowId: workflowId(id),
          taskQueue: 'main',
          workflowIdConflictPolicy: 'USE_EXISTING',
          args: [
            {
              publicationId: id,
              dueAt: dueAt.toISOString(),
              taskQueue: post.integration.providerIdentifier
                .split('-')[0]
                .toLowerCase(),
            },
          ],
        });
        await this._repository.setStarted(id);
      } catch (err) {
        this._logger.error(`Could not start ${id}: ${(err as Error)?.message}`);
      }
    }
  }

  // The runs that are gone (somebody ended them, or Temporal lost its history)
  // leave their row open, whatever its date
  async reconcile() {
    const client = this._temporalService.client.getRawClient()!;
    for (const row of await this._repository.quiet()) {
      try {
        const { status } = await client.workflow
          .getHandle(workflowId(row.id))
          .describe();
        if (status.name === 'RUNNING') {
          continue;
        }
      } catch (err) {
        if (!(err instanceof WorkflowNotFoundError)) {
          return; // Temporal does not answer: nobody is given up for that
        }
      }

      if (row.phase === 'preparing') {
        await this._repository.move(
          row,
          ['preparing'],
          { phase: 'waiting', runId: null, startedAt: null },
          row.updatedAt
        );
        continue;
      }
      await this.record(row, row.step, { stepPostId: '', isLast: false }, {
        status: 'interrupted',
      });
    }
  }

  // The run takes the publication, before anything that can fail. Null when it
  // is not there to be taken: it has another date, or another run has it.
  async claim(id: string, runId: string) {
    const isTaken =
      (await this._repository.move({ id, runId: null }, ['waiting'], {
        phase: 'preparing',
        runId,
      })) ||
      (await this._repository.move({ id, runId }, ['preparing'], {
        phase: 'preparing',
      }));
    const publication = isTaken && (await this._repository.load(id));
    if (!publication) {
      return null;
    }
    if (publication.post.deletedAt) {
      await this._repository.cancel(id);
      return null;
    }
    return publication;
  }

  // Why it cannot go out, if so. `dueAt` and now: what had to go out in a pause
  // does not, also when the pause is over
  private async refusal(
    { organizationId, organization, post: { integration } }: Publication,
    { step, dueAt, pendingData }: Pick<Attempt, 'step' | 'dueAt' | 'pendingData'>
  ): Promise<Result | undefined> {
    if (
      organization.organization.deletedAt ||
      (await this._repository.wasPausedAt(organizationId, [dueAt, new Date()]))
    ) {
      return { error: ORGANIZATION_PAUSED_MESSAGE, missed: true };
    }
    if (!step && !pendingData && Date.now() - dueAt.getTime() > MAX_LATE_MS) {
      return { error: TOO_LATE_MESSAGE, missed: true };
    }
    if (integration.deletedAt) {
      return { error: CHANNEL_DELETED_MESSAGE };
    }
    if (integration.disabled) {
      return { error: 'Channel disabled' };
    }
    if (integration.refreshNeeded || integration.inBetweenSteps) {
      return { error: 'Refresh channel needed' };
    }
  }

  // One step: the post, one comment, or the rest of what the network took its
  // time to prepare. `publish` gets the function that wraps the call to the
  // provider. What fails before that call is thrown, and it can be repeated.
  async attempt(
    attempt: Attempt,
    publish: (
      send: <T>(call: () => Promise<T>) => Promise<T>
    ) => Promise<StepOutcome>,
    refreshToken: (cause: string) => Promise<boolean>
  ): Promise<StepOutcome> {
    const before = attempt.pendingData ? 'pending' : 'preparing';
    const unknown: StepOutcome = attempt.pendingData
      ? { status: 'pending', pendingData: attempt.pendingData }
      : { status: 'interrupted' };
    let isSent = false;
    let refused: Refused | undefined;

    const check = async () => {
      const publication = await this._repository.load(attempt.id);
      const result = publication && (await this.refusal(publication, attempt));
      if (result) {
        refused = new Refused(result);
        throw refused;
      }
    };
    const send = async <T>(call: () => Promise<T>): Promise<T> => {
      await check();
      isSent = await this._repository.move(attempt, [before], { phase: 'sending' });
      if (!isSent) {
        throw new Error('An earlier attempt was already sending');
      }
      try {
        return await runWithGate(() => this.patiently(check), call);
      } catch (err) {
        // the network said no to the token, so it did nothing
        if (err instanceof RefreshToken) {
          await this._repository.move(attempt, ['sending'], { phase: before });
          isSent = false;
        }
        throw err;
      }
    };

    for (let isRetry = false; ; isRetry = true) {
      try {
        const outcome = await publish(send);
        if (outcome.status !== 'over') {
          await this._repository.move(attempt, ['sending'], { phase: 'pending' });
        }
        return outcome;
      } catch (err) {
        if (refused) {
          return { status: 'over', result: refused.result };
        }
        if (err instanceof RefreshToken) {
          if (!isRetry && (await refreshToken(err.message || ''))) {
            continue;
          }
          return { status: 'over', result: { error: 'Refresh channel needed' } };
        }
        if (err instanceof BadBody) {
          return { status: 'over', result: this.rejection(err) };
        }
        // was it this attempt, or one before it in the same run?
        const current = isSent ? undefined : await this._repository.load(attempt.id);
        if (isSent || current?.phase === 'sending') {
          this._logger.error(`${attempt.id} was interrupted: ${(err as Error)?.message}`);
          return unknown;
        }
        throw err;
      }
    }
  }

  // In the middle of a call to the network, a database that does not answer for
  // a moment would leave the post without anybody knowing if it went out
  private async patiently(check: () => Promise<void>) {
    for (let tries = 1; ; tries++) {
      try {
        return await check();
      } catch (err) {
        if (err instanceof Refused || tries === 5) {
          throw err;
        }
        await timer(2000);
      }
    }
  }

  // The shape that the workflows of upstream leave in Post.error, for whoever
  // reads it (PostsRepository.curatedError)
  rejection(err: BadBody): Result {
    return {
      error: JSON.stringify({
        cause: { type: err.type, failure: { message: err.message } },
      }),
      body: JSON.stringify(err.details || []),
    };
  }

  // A status of the network that says that it has not published it yet
  async setPending(attempt: Pick<Attempt, 'id' | 'runId' | 'step'>) {
    await this._repository.move(attempt, ['sending'], { phase: 'pending' });
  }

  async record(
    { id, ...owner }: { id: string; runId: string | null; updatedAt?: Date },
    step: number,
    position: { stepPostId: string; isLast: boolean },
    outcome: StepOutcome
  ) {
    const publication = await this._repository.load(id);
    if (!publication || publication.step !== step) {
      return null;
    }
    return this._repository.record(
      publication,
      { runId: owner.runId, updatedAt: owner.updatedAt },
      position,
      outcome.status === 'over'
        ? outcome.result
        : {
            error:
              publication.phase === 'preparing'
                ? NOT_SENT_MESSAGE
                : INTERRUPTED_MESSAGE,
          }
    );
  }

  // A repost or a comment that a channel does on its own, hours after a post.
  // It is not repeated: nobody can tell if a failed one was done.
  async plug(
    id: string,
    plug: { plugId?: string; integrationId?: string; dueAt: Date },
    run: () => Promise<boolean>
  ): Promise<boolean> {
    const check = async () => {
      const publication = await this._repository.load(id);
      if (
        !publication ||
        publication.post.deletedAt ||
        (await this.refusal(publication, { step: 1, dueAt: plug.dueAt })) ||
        !(await this._repository.isPlugOn(plug.plugId, plug.integrationId))
      ) {
        throw new Refused({ error: '' });
      }
    };
    try {
      await check();
      return await runWithGate(() => this.patiently(check), run);
    } catch (err) {
      if (!(err instanceof Refused)) {
        this._logger.error(`A plug of ${id} failed: ${(err as Error)?.message}`);
      }
      return false;
    }
  }
}

