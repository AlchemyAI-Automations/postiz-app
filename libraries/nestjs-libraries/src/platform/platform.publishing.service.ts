import { Injectable, Logger } from '@nestjs/common';
import { Integration, Post } from '@prisma/client';
import { ApplicationFailure } from '@temporalio/common';
import { TemporalService } from 'nestjs-temporal-core';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { BadBody } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { setHeartbeatDetails } from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';
import {
  CHANNEL_DELETED_MESSAGE,
  ORGANIZATION_PAUSED_MESSAGE,
  UNCONFIRMED_MESSAGE,
} from '@gitroom/nestjs-libraries/platform/platform.post.error';
import {
  assertNotAbandoned,
  runWithGate,
} from '@gitroom/nestjs-libraries/platform/platform.gate';
import {
  currentRun,
  inFlightSince,
  PublishingRun,
} from '@gitroom/nestjs-libraries/platform/platform.transition';

// A database that does not answer must not hold the publication
const CHECK_TIMEOUT_MS = 10_000;
const DAY_MS = 24 * 60 * 60 * 1000;

// `platform` comes with the post (PostsRepository.getPost): whether Creatia
// created the organization is known without asking again
type Channel = Pick<Integration, 'id' | 'organizationId' | 'providerIdentifier'> & {
  platform?: boolean;
};
type ScheduledPost = Pick<Post, 'id'> & { scheduleVersion?: number };

const postSelect = {
  state: true,
  deletedAt: true,
  publishDate: true,
  intervalInDays: true,
  publishRunId: true,
  publishClaimedAt: true,
} as const;

// The last word before something goes out to a network. Always called inside
// withHeartbeat: the workflows take an activity without heartbeats as one that
// never started, and run it again.
@Injectable()
export class PlatformPublishingService {
  private readonly _logger = new Logger(PlatformPublishingService.name);

  constructor(
    private _post: PrismaRepository<'post'>,
    private _integration: PrismaRepository<'integration'>,
    private _platform: PrismaRepository<'platformOrganization'>,
    private _temporalService: TemporalService
  ) {}

  // A post, or the rest of one that the network took its time to prepare
  async publish<T>(
    channel: Channel,
    send: () => Promise<T>,
    post?: ScheduledPost
  ): Promise<T> {
    const run = currentRun();
    await this.decide(channel, async (isLate) => {
      await this.assertAvailable(channel, run?.postId);
      if (run?.postId) {
        await this.claim(channel, run, isLate, post);
      }
    });
    return this.send(channel, send);
  }

  // A comment of the thread, or a plug: there is no claim to take
  async follow<T>(channel: Channel, send: () => Promise<T>): Promise<T> {
    await this.decide(channel, () => this.assertAvailable(channel));
    return this.send(channel, send);
  }

  async isPaused(organizationId: string) {
    return !!(await this._platform.model.platformOrganization.findFirst({
      where: { organizationId, pausedAt: { not: null } },
      select: { organizationId: true },
    }));
  }

  private send<T>(channel: Channel, send: () => Promise<T>) {
    assertNotAbandoned();
    return runWithGate(
      channel.platform
        ? () => this.bounded(() => this.assertNotPaused(channel))
        : undefined,
      send
    );
  }

  // A decision is always obeyed. When there is none, because the database did
  // not answer, an organization of Creatia does not publish and the workflow
  // tries again; any other one publishes, as it did before all this existed.
  private async decide(
    channel: Channel,
    check: (isLate: () => boolean) => Promise<void>
  ) {
    setHeartbeatDetails(`${channel.providerIdentifier}: publishing check`);
    let isLate = false;
    try {
      await this.bounded(() => check(() => isLate));
    } catch (err) {
      if (err instanceof ApplicationFailure || channel.platform) {
        throw err;
      }
      isLate = true;
      this._logger.error(
        `Publishing without the check of ${channel.organizationId}: ${
          (err as Error)?.message
        }`
      );
    }
  }

  private async bounded<T>(check: () => Promise<T>): Promise<T> {
    let timeout: NodeJS.Timeout;
    try {
      return await Promise.race([
        check(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('The publishing check took too long')),
            CHECK_TIMEOUT_MS
          );
        }),
      ]);
    } finally {
      clearTimeout(timeout!);
    }
  }

  private refuse(channel: Channel, message: string): never {
    // The answer that every version of the post workflow - frozen once on
    // main - takes as final: ERROR with this text, and never tried again
    throw new BadBody(channel.providerIdentifier, '{}', '{}', message);
  }

  private async assertAvailable(channel: Channel, postId?: string | null) {
    const current = await this._integration.model.integration.findUnique({
      where: { id: channel.id },
      select: { deletedAt: true },
    });
    if (current?.deletedAt) {
      this.refuse(channel, CHANNEL_DELETED_MESSAGE);
    }
    if (channel.platform) {
      await this.assertNotPaused(channel, postId);
    }
  }

  private async assertNotPaused(channel: Channel, postId?: string | null) {
    const organization =
      await this._platform.model.platformOrganization.findUnique({
        where: { organizationId: channel.organizationId },
        select: {
          pausedAt: true,
          lastPausedAt: true,
          resumedAt: true,
          organization: { select: { deletedAt: true } },
        },
      });
    if (!organization) {
      return;
    }

    if (organization.pausedAt || organization.organization.deletedAt) {
      this.refuse(channel, ORGANIZATION_PAUSED_MESSAGE);
    }

    const { lastPausedAt, resumedAt } = organization;
    if (postId && lastPausedAt && resumedAt) {
      const due = await this.dueDate(postId);
      if (due && due >= lastPausedAt && due < resumedAt) {
        this.refuse(channel, ORGANIZATION_PAUSED_MESSAGE);
      }
    }
  }

  // When this publication had to go out: the worker can be hours late
  private async dueDate(postId: string) {
    const post = await this._post.model.post.findUnique({
      where: { id: postId },
      select: { publishDate: true, intervalInDays: true, state: true },
    });
    if (!post?.intervalInDays || post.state === 'QUEUE') {
      return post?.publishDate;
    }

    const first = post.publishDate.getTime();
    const interval = post.intervalInDays * DAY_MS;
    return new Date(
      first + Math.floor((Date.now() - first) / interval) * interval
    );
  }

  // One run per schedule. It is a conditional update of the row, so a new
  // schedule and a publication can never both win.
  private async claim(
    channel: Channel,
    run: PublishingRun,
    isLate: () => boolean,
    post?: ScheduledPost
  ) {
    const mine = { publishRunId: run.runId, publishClaimedAt: new Date() };
    const where = {
      id: run.postId!,
      organizationId: channel.organizationId,
      deletedAt: null as Date | null,
    };

    const { count } = await this._post.model.post.updateMany({
      where: {
        ...where,
        OR: [
          {
            state: 'QUEUE',
            publishRunId: null,
            ...(post?.scheduleVersion !== undefined
              ? { scheduleVersion: post.scheduleVersion }
              : {}),
          },
          // the same run again: the rest of the post, or an error that the
          // workflow repeats after writing it on the post
          { state: { in: ['QUEUE', 'ERROR'] }, publishRunId: run.runId },
        ],
      },
      data: { ...mine, state: 'QUEUE' },
    });
    if (count) {
      return;
    }

    const repeated = await this._post.model.post.updateMany({
      where: {
        ...where,
        intervalInDays: { not: null },
        state: { in: ['PUBLISHED', 'ERROR'] },
      },
      data: mine,
    });
    if (repeated.count) {
      return;
    }

    await this.handOver(channel, run, isLate);
  }

  // Somebody else has the post: it was scheduled again, it already went out or
  // another run is sending it. This run ends without touching the post, and
  // without telling anybody about an error that did not happen.
  private async handOver(
    channel: Channel,
    run: PublishingRun,
    isLate: () => boolean
  ): Promise<never> {
    const post = await this._post.model.post.findUnique({
      where: { id: run.postId! },
      select: postSelect,
    });

    // The run that claimed it is gone (a Temporal that lost its history):
    // sending it again could be the second time, so a person has to look
    if (
      post?.state === 'QUEUE' &&
      post.publishRunId &&
      post.publishClaimedAt! <= inFlightSince()
    ) {
      await this._post.model.post.updateMany({
        where: { id: run.postId!, publishRunId: post.publishRunId },
        data: { publishRunId: run.runId },
      });
      this.refuse(channel, UNCONFIRMED_MESSAGE);
    }

    if (!isLate()) {
      await this._temporalService.client
        .getRawClient()
        ?.workflow.getHandle(run.workflowId, run.runId)
        .terminate('The post belongs to another run')
        .catch((err) => this._logger.error(err?.message));
    }
    return this.refuse(channel, 'This post is being handled by another run');
  }
}
