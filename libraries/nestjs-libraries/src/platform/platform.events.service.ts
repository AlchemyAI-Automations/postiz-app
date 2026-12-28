import { Injectable, Logger } from '@nestjs/common';
import { PlatformEvent as PlatformEventRow, Prisma } from '@prisma/client';
import { createHmac } from 'crypto';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { PlatformPostsRepository } from '@gitroom/nestjs-libraries/platform/platform.posts.repository';
import {
  PostErrorCode,
  redactForClient,
} from '@gitroom/nestjs-libraries/platform/platform.post.error';
import { PENDING_PREFIX } from '@gitroom/nestjs-libraries/platform/platform.gate';

export const isEventsEnabled = () =>
  !!process.env.CREATIA_EVENTS_URL && !!process.env.CREATIA_EVENTS_SECRET;

export type PlatformEvent = {
  id: string;
  version: number;
  type: 'post.published' | 'post.failed' | 'channel.reconnect_needed';
  occurredAt: string;
  orgId: string;
  externalId: string | null;
  integrationId: string;
  integration: string;
  postId: string | null;
  group: string | null;
  state: 'PUBLISHED' | 'ERROR' | 'RECONNECT_NEEDED';
  error: string | null;
  errorCode: PostErrorCode | null;
  releaseURL: string | null;
  publishDate: string | null;
};

const LEASE_MS = 60_000;
const FIRST_RETRY_MS = 10_000;
const MAX_RETRY_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRE_MS = 14 * DAY_MS;
const KEEP_MS = 30 * DAY_MS;

// The event of a channel that is waiting for somebody to connect it again
const OPEN_RECONNECT = 'reconnect:open:';
const needsReconnection = {
  deletedAt: null,
  organization: { platform: { isNot: null } },
  OR: [
    { refreshNeeded: true },
    {
      inBetweenSteps: true,
      NOT: { internalId: { startsWith: PENDING_PREFIX } },
    },
  ],
} satisfies Prisma.IntegrationWhereInput;

export const signPlatformEvent = (
  secret: string,
  timestamp: string,
  body: string
) =>
  `sha256=${createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex')}`;

// Sends the rows of PlatformEvent to Creatia, until it answers or two weeks
// pass. Only for its organizations. The one of a post is written with its
// result (platform.publications.repository.ts) and the one of a channel comes
// from its row, so nothing is lost if this is not running. Several processes
// can run it: whoever moves `nextAttemptAt` first sends the event.
@Injectable()
export class PlatformEventsService {
  private readonly _logger = new Logger(PlatformEventsService.name);

  constructor(
    private _events: PrismaRepository<'platformEvent'>,
    private _integration: PrismaRepository<'integration'>,
    private _posts: PlatformPostsRepository
  ) {
    if (!process.env.CREATIA_EVENTS_URL !== !process.env.CREATIA_EVENTS_SECRET) {
      this._logger.error(
        'CREATIA_EVENTS_URL and CREATIA_EVENTS_SECRET go together: no event is written until both are set'
      );
    }
  }

  async dispatch() {
    if (!isEventsEnabled()) {
      return;
    }

    const due = await this._events.model.platformEvent.findMany({
      where: {
        deliveredAt: null,
        supersededAt: null,
        expiredAt: null,
        nextAttemptAt: { lte: new Date() },
      },
      orderBy: { sequence: 'asc' },
      take: 20,
    });
    await Promise.all(due.map((event) => this.process(event)));
  }

  private async process(event: PlatformEventRow) {
    try {
      // Only the last state of a post or channel matters
      const newer = await this._events.model.platformEvent.findFirst({
        where: {
          sequence: { gt: event.sequence },
          ...(event.postId
            ? { postId: event.postId }
            : { integrationId: event.integrationId }),
        },
        select: { id: true },
      });
      if (newer) {
        await this.close(event.id, { supersededAt: new Date() });
        return;
      }

      const attempts = event.attempts + 1;
      const { count } = await this._events.model.platformEvent.updateMany({
        where: {
          id: event.id,
          nextAttemptAt: event.nextAttemptAt,
          deliveredAt: null,
          supersededAt: null,
        },
        data: { nextAttemptAt: new Date(Date.now() + LEASE_MS), attempts },
      });
      if (!count) {
        return;
      }

      const current = await this.describe(event);
      if (!current) {
        await this.close(event.id, { supersededAt: new Date() });
        return;
      }

      // written before the first attempt, so every repetition says the same
      const body = event.payload || JSON.stringify(current);
      if (!event.payload) {
        await this.close(event.id, { payload: body });
      }

      try {
        await this.send(event, body);
      } catch (err) {
        await this.close(event.id, {
          lastError: redactForClient(String((err as Error)?.message || err)),
          nextAttemptAt: new Date(
            Date.now() +
              Math.min(FIRST_RETRY_MS * 2 ** (attempts - 1), MAX_RETRY_MS)
          ),
        });
        return;
      }
      await this.close(event.id, { deliveredAt: new Date(), lastError: null });
    } catch (err) {
      this._logger.error(
        `Could not process the event ${event.id}: ${redactForClient(
          String((err as Error)?.message || err)
        )}`
      );
    }
  }

  private close(id: string, data: Partial<PlatformEventRow>) {
    return this._events.model.platformEvent.update({ where: { id }, data });
  }

  // Null when it is not true anymore: the channel was connected again, or the
  // post was scheduled again and will have another result
  private async describe(event: PlatformEventRow): Promise<PlatformEvent | null> {
    const base = {
      id: event.id,
      version: event.sequence,
      occurredAt: event.createdAt.toISOString(),
    };

    if (event.postId) {
      const post = await this._posts.getForEvent(event.postId);
      const state = event.type === 'post.published' ? 'PUBLISHED' : 'ERROR';
      return post?.state !== state
        ? null
        : {
            ...base,
            type: event.type as PlatformEvent['type'],
            orgId: post.orgId,
            externalId: post.externalId,
            integrationId: post.integration.id,
            integration: post.integration.identifier,
            postId: post.id,
            group: post.group,
            state,
            error: post.error,
            errorCode: post.errorCode,
            releaseURL: post.releaseURL,
            publishDate: post.publishDate.toISOString(),
          };
    }

    const channel = await this._integration.model.integration.findUnique({
      where: { id: event.integrationId! },
      select: {
        id: true,
        providerIdentifier: true,
        organizationId: true,
        deletedAt: true,
        refreshNeeded: true,
        inBetweenSteps: true,
        organization: { select: { platform: { select: { externalId: true } } } },
      },
    });
    return !channel ||
      channel.deletedAt ||
      (!channel.refreshNeeded && !channel.inBetweenSteps)
      ? null
      : {
          ...base,
          type: 'channel.reconnect_needed',
          orgId: channel.organizationId,
          externalId: channel.organization.platform?.externalId || null,
          integrationId: channel.id,
          integration: channel.providerIdentifier,
          postId: null,
          group: null,
          state: 'RECONNECT_NEEDED',
          error: 'The channel has to be connected again',
          errorCode: 'channel_reconnect_needed',
          releaseURL: null,
          publishDate: null,
        };
  }

  // Every attempt is signed again, so the receiver can refuse old timestamps
  private async send(event: PlatformEventRow, body: string) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const response = await fetch(process.env.CREATIA_EVENTS_URL!, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Postiz-Event': event.type,
        'X-Postiz-Event-Id': event.id,
        'X-Postiz-Timestamp': timestamp,
        'X-Postiz-Signature': signPlatformEvent(
          process.env.CREATIA_EVENTS_SECRET!,
          timestamp,
          body
        ),
      },
      body,
      // the events go to the configured address and nowhere else
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
    await response.body?.cancel();

    if (!response.ok) {
      throw new Error(`The events receiver answered ${response.status}`);
    }
  }

  // The channels that stopped working since the last time, whoever noticed: the
  // row says it, so there is nothing to write along with it
  async noticeChannels() {
    if (!isEventsEnabled()) {
      return;
    }

    // connected again: the next time will be another event
    for (const event of await this._events.model.platformEvent.findMany({
      where: {
        dedupeKey: { startsWith: OPEN_RECONNECT },
        integration: { NOT: needsReconnection },
      },
      select: { id: true },
    })) {
      await this.close(event.id, { dedupeKey: `reconnect:${event.id}` });
    }

    const channels = await this._integration.model.integration.findMany({
      where: {
        ...needsReconnection,
        platformEvents: { none: { dedupeKey: { startsWith: OPEN_RECONNECT } } },
      },
      select: { id: true },
      take: 100,
    });
    await this._events.model.platformEvent.createMany({
      data: channels.map(({ id }) => ({
        type: 'channel.reconnect_needed',
        dedupeKey: OPEN_RECONNECT + id,
        integrationId: id,
      })),
      skipDuplicates: true,
    });
  }

  // Does not depend on Creatia answering, nor on having where to send them
  async clean() {
    const before = new Date(Date.now() - KEEP_MS);
    const { count } = await this._events.model.platformEvent.updateMany({
      where: {
        deliveredAt: null,
        supersededAt: null,
        expiredAt: null,
        createdAt: { lt: new Date(Date.now() - EXPIRE_MS) },
      },
      data: { expiredAt: new Date() },
    });
    if (count) {
      this._logger.error(`${count} events expired without being delivered`);
    }
    await this._events.model.platformEvent.deleteMany({
      where: {
        OR: [
          { deliveredAt: { lt: before } },
          { supersededAt: { lt: before } },
          { expiredAt: { lt: before } },
        ],
      },
    });
  }
}
