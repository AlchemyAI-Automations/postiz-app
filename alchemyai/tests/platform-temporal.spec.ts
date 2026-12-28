// What needs Temporal is only done when Temporal says so.
import 'reflect-metadata';

const turns = new Map();
jest.doMock('@gitroom/nestjs-libraries/redis/redis.service', () => ({
  ioRedis: {
    get: async (key: string) => turns.get(key),
    set: async (key: string, value: string) => (turns.has(key) ? null : turns.set(key, value) && 'OK'),
    del: async (key: string) => turns.delete(key),
  },
}));
// what the services only name in their constructors, and is heavy to load
const services = {
  'sets/sets.service': 'SetsService',
  'signatures/signature.service': 'SignatureService',
  'autopost/autopost.service': 'AutopostService',
  'autopost/autopost.repository': 'AutopostRepository',
  'webhooks/webhooks.service': 'WebhooksService',
  'posts/posts.service': 'PostsService',
  'integrations/integration.service': 'IntegrationService',
};
for (const [path, name] of Object.entries(services)) {
  jest.doMock(`@gitroom/nestjs-libraries/database/prisma/${path}`, () => ({ [name]: class {} }));
}

const temporal = (workflow = {}) => {
  const client = { workflow, withDeadline: (_: number, run: () => unknown) => run() };
  return { client: { getRawClient: () => client } };
};

// a public address that needs no DNS
const body = {
  title: 'Feed', url: 'https://1.1.1.1/feed.xml', onSlot: false, syncLast: false, active: true,
  addPicture: false, generateContent: false, content: '', integrations: [],
};
const make = (...results: unknown[]) => {
  const processCron = jest.fn();
  results.forEach((result) => processCron.mockResolvedValueOnce(result));
  const deleteAutopost = jest.fn();
  const autopost = { id: 'feed', active: true, integrations: '[]' };
  const {
    PlatformContentService,
  } = require('@gitroom/backend/public-api/platform/platform.content.service');
  const service = new PlatformContentService(
    {},
    {},
    { processCron, getAutoposts: async () => [autopost] },
    { createAutopost: async () => autopost, changeActive: async () => autopost, deleteAutopost },
    {},
    {},
    { getIntegrationsList: async () => [] },
    temporal()
  );
  return { service, processCron, deleteAutopost };
};

const actions: [string, (service: any) => Promise<any>, number][] = [
  ['creating', (service) => service.save('org', 'autoposts', body), 1],
  ['editing', (service) => service.save('org', 'autoposts', body, 'feed'), 0],
  ['activating', (service) => service.activateAutopost('org', 'feed', true), 0],
];

it.each(actions)('%s an autopost starts it once', async (_, run, deleted) => {
  // a second start would fail, and it says nothing about the first one
  const started = make({}, false);
  expect((await run(started.service)).id).toBe('feed');
  expect(started.processCron).toHaveBeenCalledTimes(1);

  const refused = make(false, {});
  await expect(run(refused.service)).rejects.toMatchObject({ status: 503 });
  expect(refused.processCron).toHaveBeenCalledTimes(1);
  expect(refused.deleteAutopost).toHaveBeenCalledTimes(deleted);
});

describe('moving a post', () => {
  const published = {
    state: 'PUBLISHED', publishDate: new Date('2027-01-01T10:00:00Z'), releaseId: 'net-1', releaseURL: 'https://net.example/1',
  };
  const later = { date: '2027-02-01T10:00:00Z', republish: true };
  const setUp = (workflow: object) => {
    const row = { ...published, integration: { identifier: 'facebook' } };
    const isSame = (seen: any) => row.state === seen.state && +row.publishDate === +seen.publishDate;
    const repository = {
      get: async () => ({ ...row }),
      reschedule: async (_org: string, _id: string, seen: any, data: any) => isSame(seen) && !!Object.assign(row, data),
    };
    const {
      PlatformPostsService,
    } = require('@gitroom/nestjs-libraries/platform/platform.posts.service');
    const service = new PlatformPostsService(repository, {}, temporal({ list: async function* () {}, ...workflow }));
    return { row, move: () => service.changeDate('org', 'post', later) };
  };

  it('puts everything back when Temporal does not take it', async () => {
    const start = jest.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({});
    const { row, move } = setUp({ start });
    await expect(move()).rejects.toMatchObject({ status: 503 });
    expect(row).toMatchObject(published);
    expect(await move()).toMatchObject({ state: 'QUEUE', publishDate: new Date(later.date), releaseId: null });
    expect(start).toHaveBeenLastCalledWith(
      'postWorkflowV112',
      expect.objectContaining({ workflowId: 'post_post', workflowIdConflictPolicy: 'TERMINATE_EXISTING' })
    );
  });

  it('is one at a time', async () => {
    let finish = (_: unknown) => {};
    const start = jest.fn(() => new Promise((resolve) => (finish = resolve)));
    const { move } = setUp({ start });
    const first = move();
    await expect(move()).rejects.toMatchObject({ status: 409 });
    while (!start.mock.calls.length) {
      await new Promise(setImmediate);
    }
    finish({});
    expect(await first).toMatchObject({ state: 'QUEUE' });
    expect(start).toHaveBeenCalledTimes(1);
  });
});
