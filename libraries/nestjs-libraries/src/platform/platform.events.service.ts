import { Injectable, Logger } from '@nestjs/common';
import { Integration } from '@prisma/client';
import { createHmac, randomUUID } from 'crypto';
import { TemporalService } from 'nestjs-temporal-core';
import { TypedSearchAttributes } from '@temporalio/common';
import { organizationId } from '@gitroom/nestjs-libraries/temporal/temporal.search.attribute';
import { PlatformPostsRepository } from '@gitroom/nestjs-libraries/platform/platform.posts.repository';
import { PlatformOrganizationsRepository } from '@gitroom/nestjs-libraries/platform/platform.organizations.repository';
import {
  PostErrorCode,
  redactForClient,
} from '@gitroom/nestjs-libraries/platform/platform.post.error';

export type PlatformEvent = {
  id: string;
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

export const signPlatformEvent = (
  secret: string,
  timestamp: string,
  body: string
) =>
  `sha256=${createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex')}`;

// Tells Creatia what happened, so it never has to poll. One event at a time
// per post and per channel: a newer one replaces the one that could not be
// delivered yet, because only the last state matters.
@Injectable()
export class PlatformEventsService {
  private readonly _logger = new Logger(PlatformEventsService.name);

  constructor(
    private _posts: PlatformPostsRepository,
    private _organizations: PlatformOrganizationsRepository,
    private _temporalService: TemporalService
  ) {
    if (!process.env.CREATIA_EVENTS_URL !== !process.env.CREATIA_EVENTS_SECRET) {
      this._logger.error(
        'CREATIA_EVENTS_URL and CREATIA_EVENTS_SECRET go together: no event is sent until both are set'
      );
    }
  }

  private isEnabled() {
    return !!process.env.CREATIA_EVENTS_URL && !!process.env.CREATIA_EVENTS_SECRET;
  }

  // Called after a workflow writes the result of a post. The post is already
  // published (or failed) here: a problem with the event must never reach the
  // workflow, which would take it as a problem with the post.
  async postChanged(postId: string) {
    if (!this.isEnabled()) {
      return;
    }

    try {
      const post = await this._posts.getForEvent(postId);
      if (!post || (post.state !== 'PUBLISHED' && post.state !== 'ERROR')) {
        return;
      }

      await this.enqueue(`post_${post.id}`, {
        type: post.state === 'PUBLISHED' ? 'post.published' : 'post.failed',
        orgId: post.orgId,
        externalId: post.externalId,
        integrationId: post.integration.id,
        integration: post.integration.identifier,
        postId: post.id,
        group: post.group,
        state: post.state,
        error: post.error,
        errorCode: post.errorCode,
        releaseURL: post.releaseURL,
        publishDate: post.publishDate.toISOString(),
      });
    } catch (err) {
      this.logFailure(`post ${postId}`, err);
    }
  }

  async channelNeedsReconnection(
    orgId: string,
    integration: Pick<Integration, 'id' | 'providerIdentifier'>,
    cause = ''
  ) {
    if (!this.isEnabled()) {
      return;
    }

    try {
      const organization = await this._organizations.get(orgId);

      await this.enqueue(`channel_${integration.id}`, {
        type: 'channel.reconnect_needed',
        orgId,
        externalId: organization?.externalId || null,
        integrationId: integration.id,
        integration: integration.providerIdentifier,
        postId: null,
        group: null,
        state: 'RECONNECT_NEEDED',
        error: cause ? redactForClient(cause) : null,
        errorCode: 'channel_reconnect_needed',
        releaseURL: null,
        publishDate: null,
      });
    } catch (err) {
      this.logFailure(`channel ${integration.id}`, err);
    }
  }

  private logFailure(subject: string, err: unknown) {
    this._logger.error(
      `Could not queue the event of ${subject}: ${redactForClient(
        String((err as Error)?.message || err)
      )}`
    );
  }

  private async enqueue(
    subject: string,
    event: Omit<PlatformEvent, 'id' | 'occurredAt'>
  ) {
    await this._temporalService.client
      .getRawClient()
      ?.workflow.start('platformEventWorkflowV1', {
        workflowId: `platform_event_${subject}`,
        taskQueue: 'main',
        workflowIdConflictPolicy: 'TERMINATE_EXISTING',
        args: [
          {
            id: randomUUID(),
            occurredAt: new Date().toISOString(),
            ...event,
          } satisfies PlatformEvent,
        ],
        // Without the postId attribute: deleting or rescheduling a post
        // terminates every running workflow that has it
        typedSearchAttributes: new TypedSearchAttributes([
          { key: organizationId, value: event.orgId },
        ]),
      });
  }

  // Runs in an activity, which repeats it until Creatia answers 2xx. Every
  // attempt is signed again, so the receiver can refuse old timestamps.
  async deliver(event: PlatformEvent) {
    const url = process.env.CREATIA_EVENTS_URL;
    const secret = process.env.CREATIA_EVENTS_SECRET;
    if (!url || !secret) {
      return;
    }

    const body = JSON.stringify(event);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Postiz-Event': event.type,
        'X-Postiz-Event-Id': event.id,
        'X-Postiz-Timestamp': timestamp,
        'X-Postiz-Signature': signPlatformEvent(secret, timestamp, body),
      },
      body,
      // the events go to the configured address and nowhere else
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      throw new Error(`The events receiver answered ${response.status}`);
    }
  }
}
