// The check before a publication, with a database that never answers: the
// workflows take an activity without heartbeats as one that never started and
// run it again, so the check has to happen while the activity beats, and it
// has to end.
import 'reflect-metadata';
import { AsyncLocalStorage } from 'node:async_hooks';

const mockContext = new AsyncLocalStorage<object>();
jest.mock('@temporalio/activity', () => ({
  ...jest.requireActual('@temporalio/activity'),
  Context: {
    current: () => {
      const context = mockContext.getStore();
      if (!context) {
        throw new Error('Activity context not initialized');
      }
      return context;
    },
  },
}));
jest.mock('nestjs-temporal-core', () => ({
  TemporalService: class {},
  Activity: () => () => {},
  ActivityMethod: () => () => {},
}));
jest.mock('@gitroom/nestjs-libraries/database/prisma/posts/posts.service', () => ({ PostsService: class {} }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/notifications/notification.service', () => ({ NotificationService: class {} }));
jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({ IntegrationManager: class {} }));
jest.mock('@gitroom/nestjs-libraries/integrations/refresh.integration.service', () => ({ RefreshIntegrationService: class {} }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/integrations/integration.service', () => ({ IntegrationService: class {} }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/webhooks/webhooks.service', () => ({ WebhooksService: class {} }));
jest.mock('@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service', () => ({ SubscriptionService: class {} }));

import { PostActivity } from '@gitroom/orchestrator/activities/post.activity';

// every method of it waits forever
const stalled: any = new Proxy(
  {},
  {
    get: (_, key) =>
      key === 'then'
        ? undefined
        : key === 'model'
        ? new Proxy({}, { get: () => stalled })
        : () => new Promise(() => {}),
  }
);

const start = (channel: object, last: unknown[]) => {
  const post = jest.fn(async () => [{ status: 'completed' }]);
  const heartbeat = jest.fn();
  // the platform services are the last ones of the constructor
  const activity = new (PostActivity as any)(
    {
      updateTags: async (orgId: string, posts: object[]) => posts,
      updateMedia: async (id: string, list: object[]) => list,
    },
    {},
    { getSocialIntegration: () => ({ identifier: 'x', editor: 'normal', post }) },
    { decryptTokens: async (integration: object) => integration },
    {},
    {},
    { client: { getRawClient: () => null } },
    {},
    ...last
  );
  const context = {
    heartbeat,
    info: {
      activityId: '1',
      workflowExecution: { workflowId: 'post_one', runId: 'run' },
    },
  };
  const result = mockContext.run(context, () =>
    activity.postSocialPending(
      { id: 'channel', organizationId: 'org', providerIdentifier: 'x', token: 't', ...channel },
      [{ id: 'one', content: 'Hello', image: '[]', settings: '{}' }]
    )
  );
  const outcome = result.then(
    () => 'published',
    (err: Error) => err.message
  );
  // the fake timers do not remember in which activity they were set
  const advance = (ms: number) =>
    mockContext.run(context, () => jest.advanceTimersByTimeAsync(ms));
  return { post, heartbeat, outcome, advance };
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('beats while the check waits for the database', async () => {
  const { heartbeat, advance } = start({}, [stalled, stalled]);
  await advance(20_000);
  expect(heartbeat).toHaveBeenCalled();
});

describe('after ten seconds without an answer', () => {
  const publishing = () => {
    const { PlatformPublishingService } = require('@gitroom/nestjs-libraries/platform/platform.publishing.service');
    return new PlatformPublishingService(stalled, stalled, stalled, stalled);
  };

  it('publishes for an organization that Creatia did not make', async () => {
    const { post, outcome, advance } = start({}, [publishing()]);
    await advance(9_000);
    expect(post).not.toHaveBeenCalled();
    await advance(2_000);
    expect(await outcome).toBe('published');
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('does not publish for a client, and lets the workflow repeat it', async () => {
    const { post, outcome, advance } = start({ platform: true }, [publishing()]);
    await advance(11_000);
    expect(await outcome).toBe('The publishing check took too long');
    expect(post).not.toHaveBeenCalled();
  });
});
