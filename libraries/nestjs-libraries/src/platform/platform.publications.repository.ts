import { HttpException, Injectable } from '@nestjs/common';
import { Prisma, State } from '@prisma/client';
import {
  PrismaRepository,
  PrismaTransaction,
} from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { PostsRepository } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.repository';
import { EncryptionService } from '@gitroom/nestjs-libraries/services/encryption.service';
import { isEventsEnabled } from '@gitroom/nestjs-libraries/platform/platform.events.service';

const DAY_MS = 24 * 60 * 60 * 1000;
// What nobody could send in this time after its date does not go out anymore:
// it fails with its reason, and Creatia decides (PLATFORM_API.md repeats it)
export const MAX_LATE_MS = 60 * 60 * 1000;
// The workflow of a publication starts this long before its date
const START_AHEAD_MS = 60 * 1000;
// One that did not get to take its publication is started again
const START_AGAIN_MS = 10 * 60 * 1000;
// Longer than one step takes between two writes of its phase
const QUIET_MS = 10 * 60 * 1000;

const over = (phase: 'published' | 'failed' | 'cancelled') => ({
  phase,
  open: null as boolean | null,
});

const conflict = (code: string, msg: string) =>
  new HttpException({ msg, code }, 409);

export type Result =
  | { releaseId: string; releaseURL: string }
  // `missed`: its date fell in a pause, the next one of a repeating post stays
  | { error: string; body?: string; missed?: boolean };

const publicationSelect = {
  id: true,
  organizationId: true,
  postId: true,
  dueAt: true,
  phase: true,
  step: true,
  runId: true,
  open: true,
  updatedAt: true,
  organization: {
    select: { organization: { select: { deletedAt: true } } },
  },
  post: {
    select: {
      deletedAt: true,
      intervalInDays: true,
      integration: {
        select: {
          id: true,
          providerIdentifier: true,
          deletedAt: true,
          disabled: true,
          refreshNeeded: true,
          inBetweenSteps: true,
        },
      },
    },
  },
} satisfies Prisma.PlatformPublicationSelect;

export type Publication = Prisma.PlatformPublicationGetPayload<{
  select: typeof publicationSelect;
}>;

// The rows of PlatformPublication. Every change of phase is one conditional
// update: of two that want the same row, the database lets one through.
@Injectable()
export class PlatformPublicationsRepository {
  // An organization is one of Creatia since it exists, or it never is
  private _isPlatform = new Map<string, boolean>();

  constructor(
    private _publication: PrismaRepository<'platformPublication'>,
    private _pause: PrismaRepository<'platformPause'>,
    private _platform: PrismaRepository<'platformOrganization'>,
    private _plugs: PrismaRepository<'plugs'>,
    private _integration: PrismaRepository<'integration'>,
    private _transaction: PrismaTransaction,
    private _encryptionService: EncryptionService
  ) {}

  // Not known (the database did not answer) is no: everybody else goes on as
  // if none of this existed
  async isPlatform(organizationId: string) {
    const known = this._isPlatform.get(organizationId);
    if (known !== undefined) {
      return known;
    }
    try {
      const isPlatform = !!(await this._platform.model.platformOrganization.findUnique(
        { where: { organizationId }, select: { organizationId: true } }
      ));
      this._isPlatform.set(organizationId, isPlatform);
      return isPlatform;
    } catch (err) {
      return false;
    }
  }

  private posts(tx: Prisma.TransactionClient) {
    const model = { model: tx } as any;
    return new PostsRepository(
      model,
      model,
      model,
      model,
      model,
      model,
      this._encryptionService
    );
  }

  // Changes posts and their schedule, both or none. Not while one of them is
  // on its way to the network. `seen` is what the caller read before deciding.
  change<T>(
    organizationId: string,
    { ids, group, seen, canRepublish }: {
      ids: string[];
      group?: string;
      seen?: { state: State; publishDate: Date };
      canRepublish: boolean;
    },
    write: (repository: PostsRepository) => Promise<T>,
    written: (result: T) => string[]
  ): Promise<T> {
    return this._transaction.model.$transaction(
      async (tx) => {
        const roots = await tx.post.findMany({
          where: {
            organizationId,
            deletedAt: null,
            parentPostId: null,
            OR: [{ id: { in: ids } }, ...(group ? [{ group }] : [])],
          },
          select: { id: true, state: true, intervalInDays: true },
        });
        const own = { postId: { in: roots.map(({ id }) => id) }, open: true };
        // holds the rows: whoever wants to take one waits for this change
        const waiting = await tx.platformPublication.updateMany({
          where: { ...own, phase: 'waiting' },
          data: { phase: 'waiting' },
        });
        const isFree =
          waiting.count === (await tx.platformPublication.count({ where: own }));
        const isSeen =
          !seen ||
          (
            await tx.post.updateMany({
              where: { ...seen, id: { in: ids }, organizationId },
              data: { updatedAt: new Date() },
            })
          ).count;
        if (!isFree || !isSeen) {
          throw conflict(
            'post_changed',
            'This post is being published or was changed meanwhile, load it again'
          );
        }
        if (
          !canRepublish &&
          roots.some((post) => post.state === 'PUBLISHED' && !post.intervalInDays)
        ) {
          throw conflict(
            'republish_required',
            'This post was already published, pass "republish": true to publish it again'
          );
        }

        const result = await write(this.posts(tx));
        for (const id of new Set([...own.postId.in, ...written(result)])) {
          await this.schedule(tx, id);
        }
        return result;
      },
      { maxWait: 10_000, timeout: 30_000 }
    );
  }

  // Leaves the post with the publication that its row asks for, if any
  private async schedule(tx: Prisma.TransactionClient, postId: string) {
    const post = await tx.post.findUniqueOrThrow({
      where: { id: postId },
      select: {
        organizationId: true,
        state: true,
        publishDate: true,
        intervalInDays: true,
        deletedAt: true,
        parentPostId: true,
      },
    });
    const waiting = await tx.platformPublication.findFirst({
      where: { postId, open: true },
      select: { id: true, dueAt: true },
    });

    const now = Date.now();
    const first = post.publishDate.getTime();
    const interval = (post.intervalInDays || 0) * DAY_MS;
    const isOn =
      !post.deletedAt &&
      !post.parentPostId &&
      (post.state === 'QUEUE' || (!!waiting && !!interval && post.state !== 'DRAFT'));
    // a post that repeats keeps its first date forever: its next time counts
    // from there, and a first one that is a moment late is still that one
    const dueAt = !interval
      ? Math.max(first, now)
      : first > now || (post.state === 'QUEUE' && now - first < MAX_LATE_MS)
      ? first
      : first + Math.ceil((now - first) / interval) * interval;

    const waitingAt = waiting?.dueAt.getTime();
    if (
      isOn &&
      (waitingAt === first ||
        (interval &&
          waitingAt &&
          waitingAt >= first &&
          waitingAt <= dueAt &&
          (waitingAt - first) % interval === 0))
    ) {
      return;
    }

    if (waiting) {
      await tx.platformPublication.update({
        where: { id: waiting.id },
        data: over('cancelled'),
      });
    }
    if (isOn) {
      await tx.platformPublication.create({
        data: {
          organizationId: post.organizationId,
          postId,
          dueAt: new Date(dueAt),
        },
      });
    }
  }

  // The ones whose time is close, and the ones that were left behind
  toStart() {
    const now = Date.now();
    return this._publication.model.platformPublication.findMany({
      where: {
        open: true,
        phase: 'waiting',
        dueAt: { lte: new Date(now + START_AHEAD_MS) },
        post: { deletedAt: null },
        OR: [
          { startedAt: null },
          { startedAt: { lt: new Date(now - START_AGAIN_MS) } },
        ],
      },
      orderBy: { dueAt: 'asc' },
      take: 100,
      select: {
        id: true,
        dueAt: true,
        post: { select: { integration: { select: { providerIdentifier: true } } } },
      },
    });
  }

  setStarted(id: string) {
    return this._publication.model.platformPublication.updateMany({
      where: { id, phase: 'waiting' },
      data: { startedAt: new Date() },
    });
  }

  // Taken by a run a while ago, without anything new since
  quiet() {
    return this._publication.model.platformPublication.findMany({
      where: {
        open: true,
        phase: { not: 'waiting' },
        updatedAt: { lt: new Date(Date.now() - QUIET_MS) },
      },
      take: 100,
      select: { id: true, runId: true, step: true, phase: true, updatedAt: true },
    });
  }

  load(id: string) {
    return this._publication.model.platformPublication.findUnique({
      where: { id },
      select: publicationSelect,
    });
  }

  async wasPausedAt(organizationId: string, dates: Date[]) {
    return !!(await this._pause.model.platformPause.findFirst({
      where: {
        organizationId,
        OR: dates.map((date) => ({
          startedAt: { lte: date },
          OR: [{ endedAt: null }, { endedAt: { gt: date } }],
        })),
      },
      select: { id: true },
    }));
  }

  // What a plug needs to be on: itself, or the other channel that it uses
  async isPlugOn(plugId?: string, integrationId?: string) {
    const [plug, channel] = await Promise.all([
      !plugId ||
        this._plugs.model.plugs.findFirst({
          where: { id: plugId, activated: true },
          select: { id: true },
        }),
      !integrationId ||
        this._integration.model.integration.findFirst({
          where: { id: integrationId, deletedAt: null, disabled: false },
          select: { id: true },
        }),
    ]);
    return !!plug && !!channel;
  }

  // `from` are the phases in which this run may do it
  async move(
    { id, runId, step }: { id: string; runId: string | null; step?: number },
    from: string[],
    data: Prisma.PlatformPublicationUpdateManyMutationInput,
    updatedAt?: Date
  ) {
    const { count } = await this._publication.model.platformPublication.updateMany(
      {
        where: { id, runId, step, open: true, phase: { in: from }, updatedAt },
        data,
      }
    );
    return !!count;
  }

  cancel(id: string) {
    return this._publication.model.platformPublication.updateMany({
      where: { id, open: true },
      data: over('cancelled'),
    });
  }

  // The result of one step, on the publication, on its post and as an event,
  // together. Null when it is not of this run anymore, or was already written.
  record(
    publication: Publication,
    // `updatedAt` when it is somebody else who writes it, for a run that is gone
    owner: { runId: string | null; updatedAt?: Date },
    { stepPostId, isLast }: { stepPostId: string; isLast: boolean },
    result: Result
  ) {
    const isPublished = 'releaseId' in result;
    const isOver = !isPublished || isLast;
    const interval = (publication.post.intervalInDays || 0) * DAY_MS;

    return this._transaction.model.$transaction(async (tx) => {
      const { count } = await tx.platformPublication.updateMany({
        where: { ...owner, id: publication.id, step: publication.step, open: true },
        data: isOver
          ? over(isPublished ? 'published' : 'failed')
          : { phase: 'preparing', step: { increment: 1 } },
      });
      if (!count) {
        return null;
      }

      const posts = this.posts(tx);
      if (isPublished) {
        await posts.updatePost(stepPostId, result.releaseId, result.releaseURL);
      } else {
        await posts.changeState(publication.postId, 'ERROR', result.error, result.body);
      }

      if (isEventsEnabled() && (!isPublished || !publication.step)) {
        const type = isPublished ? 'post.published' : 'post.failed';
        await tx.platformEvent.create({
          data: {
            type,
            dedupeKey: `${type}:${publication.id}`,
            postId: publication.postId,
          },
        });
      }

      // a failure ends a post that repeats, a pause does not
      if (isOver && interval && (isPublished || result.missed)) {
        const due = publication.dueAt.getTime();
        await tx.platformPublication.create({
          data: {
            organizationId: publication.organizationId,
            postId: publication.postId,
            dueAt: new Date(
              due + Math.max(1, Math.ceil((Date.now() - due) / interval)) * interval
            ),
          },
        });
      }
      return { isOver };
    });
  }
}
