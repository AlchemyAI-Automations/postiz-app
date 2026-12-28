import { Injectable } from '@nestjs/common';
import { Context } from '@temporalio/activity';
import {
  Activity,
  ActivityMethod,
  TemporalService,
} from 'nestjs-temporal-core';
import { AsyncLocalStorage } from 'async_hooks';
import { PostActivity } from '@gitroom/orchestrator/activities/post.activity';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { WebhooksService } from '@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service';
import { SubscriptionService } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service';
import {
  BadBody,
  RefreshToken,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { withHeartbeat } from '@gitroom/nestjs-libraries/temporal/temporal.heartbeat';
import {
  PlatformPublicationsService,
  StepOutcome,
} from '@gitroom/nestjs-libraries/platform/platform.publications.service';

type Step = {
  publicationId: string;
  step: number;
  // when this step had to go out
  dueAt: string;
  pendingData?: any;
};
// One that is waiting its time, as PostActivity gives it
export type Plug = {
  type: string;
  delay: number | string;
  plugId?: string;
  [field: string]: any;
};
type Send = <T>(call: () => Promise<T>) => Promise<T>;

// The calls to a provider that can leave something on the network
const PUBLISHING = ['post', 'postPending', 'comment', 'finalizePost'];
const sending = new AsyncLocalStorage<Send>();

const guarded = (manager: IntegrationManager) =>
  new Proxy(manager, {
    get: (target: any, name) =>
      name !== 'getSocialIntegration'
        ? target[name]
        : (identifier: string) => {
            const provider: any = target.getSocialIntegration(identifier);
            return (
              provider &&
              new Proxy(provider, {
                get: (_, method) =>
                  PUBLISHING.includes(String(method)) && provider[method]
                    ? (...args: unknown[]) =>
                        sending.getStore()!(() => provider[method](...args))
                    : provider[method],
              })
            );
          },
  }) as IntegrationManager;

const runId = () => Context.current().info.workflowExecution!.runId;

const toOutcome = (result: any): StepOutcome =>
  result.status === 'pending' || result.status === 'ready'
    ? { status: result.status, pendingData: result.pendingData }
    : {
        status: 'over',
        result: {
          releaseId: String(result.postId),
          releaseURL: result.releaseURL,
        },
      };

// AlchemyAI: publishes the posts of Creatia (platformPostWorkflowV1), with the
// rules of PlatformPublicationsService. What asks the network is the code of
// everybody, in a PostActivity whose providers go through `sending`.
@Injectable()
@Activity()
export class PlatformPostActivity {
  private _posts: PostActivity;

  constructor(
    postService: PostsService,
    notificationService: NotificationService,
    integrationManager: IntegrationManager,
    private _integrationService: IntegrationService,
    refreshIntegrationService: RefreshIntegrationService,
    webhookService: WebhooksService,
    temporalService: TemporalService,
    subscriptionService: SubscriptionService,
    private _publications: PlatformPublicationsService
  ) {
    this._posts = new PostActivity(
      postService,
      notificationService,
      guarded(integrationManager),
      _integrationService,
      refreshIntegrationService,
      webhookService,
      temporalService,
      subscriptionService
    );
  }

  // Always as they are now: a workflow carries neither the content nor the
  // tokens
  private async load(organizationId: string, postId: string) {
    const posts = await this._posts.getPostsList(organizationId, postId);
    return { posts, integration: posts[0]?.integration };
  }

  private async refresh(integration: any, cause: string) {
    const refreshed = await this._posts.refreshTokenWithCause(integration, cause);
    return !!refreshed && !!refreshed.accessToken;
  }

  @ActivityMethod()
  async claimPublication(publicationId: string) {
    const publication = await this._publications.claim(publicationId, runId());
    if (!publication) {
      return null;
    }

    const { posts, integration } = await this.load(
      publication.organizationId,
      publication.postId
    );
    const hasComments =
      posts.length > 1 && (await this._posts.isCommentable(integration));
    return {
      organizationId: publication.organizationId,
      postId: publication.postId,
      step: publication.step,
      steps: (hasComments ? posts : posts.slice(0, 1)).map(({ id, delay }) => ({
        id,
        delay: Number(delay || 0),
      })),
    };
  }

  @ActivityMethod()
  async sendPublication({
    organizationId,
    postId,
    publicationId,
    step,
    dueAt,
    pendingData,
  }: Step & { organizationId: string; postId: string }): Promise<StepOutcome> {
    const load = () => this.load(organizationId, postId);
    return withHeartbeat(() =>
      this._publications.attempt(
        {
          id: publicationId,
          runId: runId(),
          step,
          dueAt: new Date(dueAt),
          pendingData,
        },
        async (send) => {
          const { posts, integration } = await load();
          const [result] = await sending.run(send, async () =>
            pendingData
              ? [await this._posts.finalizePost(integration, pendingData)]
              : step
              ? this._posts.postComment(
                  posts[0].releaseId,
                  step > 1 ? posts[step - 1].releaseId : undefined,
                  integration,
                  [posts[step]]
                )
              : this._posts.postSocialPending(integration, [posts[0]])
          );
          return toOutcome(result);
        },
        async (cause) => this.refresh((await load()).integration, cause)
      )
    );
  }

  @ActivityMethod()
  async checkPublication({
    organizationId,
    postId,
    publicationId,
    step,
    pendingData,
  }: Step & { organizationId: string; postId: string }): Promise<StepOutcome> {
    const { integration } = await this.load(organizationId, postId);
    try {
      const outcome = toOutcome(
        await this._posts.checkPostStatus(integration, pendingData)
      );
      if (outcome.status !== 'over') {
        await this._publications.setPending({
          id: publicationId,
          runId: runId(),
          step,
        });
      }
      return outcome;
    } catch (err) {
      if (err instanceof BadBody) {
        return { status: 'over', result: this._publications.rejection(err) };
      }
      if (err instanceof RefreshToken) {
        return (await this.refresh(integration, err.message || ''))
          ? { status: 'pending', pendingData }
          : { status: 'interrupted' };
      }
      throw err;
    }
  }

  @ActivityMethod()
  async recordPublication(
    publicationId: string,
    step: number,
    position: { stepPostId: string; isLast: boolean },
    outcome: StepOutcome
  ) {
    return this._publications.record(
      { id: publicationId, runId: runId() },
      step,
      position,
      outcome
    );
  }

  // What comes after a post is out. The plugs have the times to wait
  @ActivityMethod()
  async followPublication(
    organizationId: string,
    postId: string,
    releaseId: string
  ): Promise<Plug[]> {
    const { posts, integration } = await this.load(organizationId, postId);
    if (!integration) {
      return [];
    }
    await this._posts.sendWebhooks(releaseId, organizationId, integration.id);
    return [
      ...(await this._posts.internalPlugs(
        integration,
        JSON.parse(posts[0].settings || '{}')
      )),
      ...(await this._posts.globalPlugs(integration)).flatMap((plug) =>
        Array.from({ length: plug.totalRuns }, (_, run) => ({
          ...plug,
          delay: plug.delay * (run + 1),
        }))
      ),
    ];
  }

  // True when this plug does not have to run again
  @ActivityMethod()
  async plugPublication(
    publicationId: string,
    organizationId: string,
    releaseId: string,
    plug: Plug,
    dueAt: string
  ): Promise<boolean> {
    const isInternal = plug.type === 'internal-plug';
    const run = async () => {
      if (isInternal) {
        await this._integrationService.processInternalPlug({
          ...plug,
          post: releaseId,
        } as any);
        return true;
      }
      return this._integrationService.processPlugs({
        ...plug,
        postId: releaseId,
      } as any);
    };

    return this._publications.plug(
      publicationId,
      {
        plugId: plug.plugId,
        integrationId: isInternal ? plug.integration : undefined,
        dueAt: new Date(dueAt),
      },
      () =>
        run().catch(async (err) => {
          // the network said no to the token, so it did nothing
          const integration =
            err instanceof RefreshToken &&
            isInternal &&
            (await this._posts.getIntegrationById(organizationId, plug.integration));
          if (!integration || !(await this.refresh(integration, err.message))) {
            throw err;
          }
          return run();
        })
    );
  }
}
