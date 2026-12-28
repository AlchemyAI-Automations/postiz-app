// Turning an autopost on asks Temporal once, and what it answers is the answer.
import 'reflect-metadata';

// what the service only names in its constructor, and is heavy to load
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
    { client: { getRawClient: () => ({ withDeadline: (_: number, run: () => unknown) => run() }) } }
  );
  return { service, processCron, deleteAutopost };
};

const actions: [string, (service: any) => Promise<any>, number][] = [
  ['creating', (service) => service.save('org', 'autoposts', body), 1],
  ['editing', (service) => service.save('org', 'autoposts', body, 'feed'), 0],
  ['activating', (service) => service.activateAutopost('org', 'feed', true), 0],
];

it.each(actions)('%s one starts it once', async (_, run, deleted) => {
  // a second start would fail, and it says nothing about the first one
  const started = make({}, false);
  expect((await run(started.service)).id).toBe('feed');
  expect(started.processCron).toHaveBeenCalledTimes(1);

  const refused = make(false, {});
  await expect(run(refused.service)).rejects.toMatchObject({ status: 503 });
  // a new one is taken away, also from Temporal: it may have started without saying it
  expect(refused.processCron.mock.calls.map(([active]) => active)).toEqual(deleted ? [true, false] : [true]);
  expect(refused.deleteAutopost).toHaveBeenCalledTimes(deleted);
});
