// The platform API (alchemyai/PLATFORM_API.md) as Creatia uses it: over http,
// against the real backend and workflows. Only the networks are fake.
import { createHmac } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { FakeNetworks, secrets } from './fake.networks';

const BACKEND = 'http://127.0.0.1:3000';
const API = '/public/v1';
const REDIRECT = 'https://creatia.fake.test/postiz/callback?from=wizard';
const SUPER_KEY = 'key-of-the-super-admin-organization';
const NORMAL_KEY = 'key-of-a-normal-organization';
const CLIENT_KEY = 'key-of-a-client-organization';

const prisma = new PrismaClient();
const networks = new FakeNetworks();

// No answer may ever carry one of these
const forbidden = [
  ...Object.values(secrets),
  Buffer.from(`editor:${secrets.blogPassword}`).toString('base64'),
  SUPER_KEY,
  CLIENT_KEY,
  process.env.FACEBOOK_APP_SECRET!,
  process.env.TELEGRAM_TOKEN!,
  process.env.CREATIA_EVENTS_SECRET!,
];
const assertNoSecrets = (where: string, text: string) => {
  for (const secret of forbidden) {
    if (text.includes(secret)) {
      throw new Error(`${where} shows a secret: ${secret.slice(0, 12)}...`);
    }
  }
};

type Reply = { status: number; body: any };
type Options = { org?: string; key?: string; body?: unknown; form?: FormData };

async function call(
  method: string,
  path: string,
  { org, key = SUPER_KEY, body, form }: Options = {}
): Promise<Reply> {
  const response = await fetch(`${BACKEND}${path}`, {
    method,
    headers: {
      ...(key ? { Authorization: key } : {}),
      ...(org ? { 'X-Postiz-Org': org } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: form || (body ? JSON.stringify(body) : undefined),
  });
  const text = await response.text();
  assertNoSecrets(`${method} ${path}`, text);
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function until<T>(
  what: string,
  check: () => Promise<T | undefined | false> | T | undefined | false,
  seconds = 90
): Promise<T> {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const found = await check();
    if (found) {
      return found;
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error(`Waited ${seconds} s for: ${what}`);
}

const inSeconds = (seconds: number) =>
  new Date(Date.now() + seconds * 1000).toISOString();

const blogPost = (integration: string, title: string, over: object = {}) => ({
  type: 'now',
  date: inSeconds(0),
  shortLink: false,
  tags: [] as { value: string; label: string }[],
  posts: [
    {
      integration: { id: integration },
      value: [{ content: `<p>${title}</p>`, image: [] as unknown[] }],
      settings: { title, type: 'posts' },
    },
  ],
  ...over,
});

const eventOf = (type: string, field: string, value: string) =>
  networks.events
    .map((event) => ({ ...event, body: JSON.parse(event.raw) }))
    .find(({ body }) => body.type === type && body[field] === value);

// Two clients of Creatia, each with a blog
let one: string;
let two: string;
let blogOne: string;
let blogTwo: string;

const connectBlog = (org: string, host: string, over: object = {}) =>
  call('POST', `${API}/integrations/connect-fields`, {
    org,
    body: {
      integration: 'wordpress',
      fields: {
        domain: `http://${host}`,
        username: 'editor',
        password: secrets.blogPassword,
        ...over,
      },
      timezone: -360,
    },
  });

const authorize = (org: string, over: object = {}) =>
  call('POST', `${API}/integrations/authorize`, {
    org,
    body: {
      integration: 'facebook',
      redirectUrl: REDIRECT,
      state: 'state-that-creatia-made-up',
      ...over,
    },
  });

// What the callback page does when the platform sends the person back
async function comeBack(authorizeUrl: string, params: object = { code: 'ok' }) {
  const state = new URL(authorizeUrl).searchParams.get('state');
  const { status, body } = await call(
    'POST',
    '/integrations/social-connect/facebook',
    { key: '', body: { state, timezone: '-360', ...params } }
  );
  expect(status).toBe(201);
  expect(Object.keys(body)).toEqual(['platformRedirect']);
  const url = new URL(body.platformRedirect);
  expect(url.origin + url.pathname).toBe(
    'https://creatia.fake.test/postiz/callback'
  );
  return Object.fromEntries(url.searchParams);
}

beforeAll(async () => {
  await networks.start();
  await prisma.organization.create({
    data: {
      id: 'super',
      name: 'AlchemyAI',
      apiKey: SUPER_KEY,
      users: {
        create: {
          role: 'SUPERADMIN',
          user: {
            create: {
              email: 'super@fake.test',
              providerName: 'LOCAL',
              timezone: 0,
              isSuperAdmin: true,
            },
          },
        },
      },
    },
  });
  await prisma.organization.create({
    data: {
      id: 'normal',
      name: 'Made in the panel',
      apiKey: NORMAL_KEY,
      users: {
        create: {
          role: 'SUPERADMIN',
          user: {
            create: {
              email: 'normal@fake.test',
              providerName: 'LOCAL',
              timezone: 0,
            },
          },
        },
      },
    },
  });
});

afterAll(async () => {
  await networks.stop();
  await prisma.$disconnect();
});

describe('organizations', () => {
  it('are only for the super admin organization', async () => {
    for (const [method, path] of [
      ['POST', '/organizations'],
      ['GET', '/organizations'],
      ['GET', '/organizations/super'],
      ['PUT', '/organizations/super'],
      ['POST', '/organizations/super/pause'],
      ['POST', '/organizations/super/resume'],
      ['DELETE', '/organizations/super'],
    ]) {
      const body = method === 'GET' ? undefined : { name: 'x', externalId: 'x' };
      expect((await call(method, API + path, { key: '', body })).status).toBe(401);
      expect(
        (await call(method, API + path, { key: NORMAL_KEY, body })).status
      ).toBe(403);
    }
    expect(
      (await call('GET', `${API}/integrations`, { key: NORMAL_KEY, org: 'super' }))
        .status
    ).toBe(403);
  });

  it('are created once per externalId, even at the same time', async () => {
    const replies = await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        call('POST', `${API}/organizations`, {
          body: { name: ' Client one ', externalId: 'client-1' },
        })
      )
    );
    expect(replies.map(({ status }) => status)).toEqual(Array(5).fill(200));
    expect(new Set(replies.map(({ body }) => body.id)).size).toBe(1);
    expect(replies.filter(({ body }) => body.created)).toHaveLength(1);
    expect(replies[0].body).toMatchObject({
      externalId: 'client-1',
      name: 'Client one',
      paused: false,
      channels: 0,
    });
    expect(await prisma.organization.count({ where: { name: 'Client one' } })).toBe(1);
    one = replies[0].body.id;

    // nobody can sign in to it, and it publishes (below) without a plan
    expect(await prisma.userOrganization.count({ where: { organizationId: one } })).toBe(0);
    expect(await prisma.subscription.count({ where: { organizationId: one } })).toBe(0);

    two = (
      await call('POST', `${API}/organizations`, {
        body: { name: 'Client two', externalId: 'client-2' },
      })
    ).body.id;
    expect(two).not.toBe(one);
  });

  it('refuse a body that is not valid', async () => {
    for (const body of [
      { name: '', externalId: 'a' },
      { name: '   ', externalId: 'a' },
      { name: 'A' },
      { name: 'A', externalId: 'with spaces' },
    ]) {
      const reply = await call('POST', `${API}/organizations`, { body });
      expect(reply.status).toBe(400);
      expect(typeof reply.body.msg).toBe('string');
    }
  });

  it('are listed, found by externalId and renamed', async () => {
    const list = (await call('GET', `${API}/organizations`)).body;
    expect(list.total).toBe(2);
    expect(list.organizations.map((o: any) => o.externalId)).toEqual([
      'client-1',
      'client-2',
    ]);

    const page = (await call('GET', `${API}/organizations?limit=1&page=1`)).body;
    expect(page.organizations.map((o: any) => o.id)).toEqual([two]);
    expect(page.hasMore).toBe(false);

    const found = await call('GET', `${API}/organizations?externalId=client-2`);
    expect(found.body.organizations.map((o: any) => o.id)).toEqual([two]);

    const renamed = await call('PUT', `${API}/organizations/${one}`, {
      body: { name: 'Client one, renamed' },
    });
    expect(renamed.body.name).toBe('Client one, renamed');
    expect((await call('GET', `${API}/organizations/${one}`)).body.name).toBe(
      'Client one, renamed'
    );
  });

  it('never touch an organization that Creatia did not create', async () => {
    for (const id of ['super', 'normal', 'does-not-exist']) {
      for (const [method, path, body] of [
        ['GET', '', undefined],
        ['PUT', '', { name: 'x' }],
        ['POST', '/pause', {}],
        ['POST', '/resume', {}],
        ['DELETE', '', undefined],
      ] as const) {
        const reply = await call(method, `${API}/organizations/${id}${path}`, {
          body,
        });
        expect([method, path, reply.status]).toEqual([method, path, 404]);
      }
    }
    expect(
      await prisma.organization.count({
        where: { id: { in: ['super', 'normal'] }, deletedAt: null },
      })
    ).toBe(2);
  });

  it('do not get the powers of the super admin one, even with a key', async () => {
    await prisma.organization.update({
      where: { id: one },
      data: { apiKey: CLIENT_KEY },
    });
    expect((await call('GET', `${API}/is-connected`, { key: CLIENT_KEY })).status).toBe(200);
    expect((await call('GET', `${API}/organizations`, { key: CLIENT_KEY })).status).toBe(403);
    expect(
      (await call('GET', `${API}/integrations`, { key: CLIENT_KEY, org: two }))
        .status
    ).toBe(403);
    await prisma.organization.update({ where: { id: one }, data: { apiKey: null } });
  });
});

describe('X-Postiz-Org', () => {
  it('acts as the client, also in uploads and media by reference', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    );
    const form = new FormData();
    form.append('file', new Blob([png], { type: 'image/png' }), 'picture.png');
    const upload = await call('POST', `${API}/upload`, { org: one, form });
    expect(upload.status).toBe(201);

    const reference = await call('POST', `${API}/upload-by-reference`, {
      org: one,
      body: { url: 'http://media.fake.test/original.png', name: 'Original' },
    });
    expect(reference.status).toBe(201);

    const media = await prisma.media.findMany({
      where: { id: { in: [upload.body.id, reference.body.id] } },
    });
    expect(media.map((m) => m.organizationId)).toEqual([one, one]);

    expect((await call('GET', `${API}/me`, { org: one })).body.organization.id).toBe(one);
    expect((await call('GET', `${API}/media`, { org: one })).body.results).toHaveLength(2);
    expect((await call('GET', `${API}/media`, { org: two })).body.results).toHaveLength(0);
    expect((await call('GET', `${API}/media`, { org: 'nope' })).status).toBe(404);
  });
});

describe('networks', () => {
  it('say how each one connects and whether it has an application', async () => {
    const { networks: list } = (await call('GET', `${API}/networks`, { org: one })).body;
    const byId = Object.fromEntries(list.map((n: any) => [n.identifier, n]));

    expect(byId.facebook).toEqual({
      identifier: 'facebook',
      name: 'Facebook Page',
      type: 'oauth',
      configured: true,
      needsSelection: true,
    });
    expect(byId.instagram.configured).toBe(true);
    expect(byId.x).toMatchObject({ type: 'oauth', configured: false });
    expect(byId.youtube).toMatchObject({ configured: false, needsSelection: true });
    expect(byId.telegram).toMatchObject({ type: 'code', configured: true });
    expect(byId.wordpress).toMatchObject({ type: 'fields', configured: true });
    expect(byId.wordpress.fields.map((f: any) => f.key)).toEqual([
      'domain',
      'username',
      'password',
    ]);
    // on by EXTRA_NETWORKS, the rest stay off
    expect(byId.threads).toMatchObject({ type: 'oauth', configured: false });
    expect(byId.bluesky).toMatchObject({ type: 'fields', configured: true });
    expect(byId.pinterest).toBeUndefined();
  });
});

describe('connecting with fields', () => {
  it('checks the fields and the credentials', async () => {
    const invalid = await connectBlog(one, 'blog-one.fake.test', { domain: 'no' });
    expect(invalid).toMatchObject({ status: 400, body: { field: 'domain' } });

    const missing = await call('POST', `${API}/integrations/connect-fields`, {
      org: one,
      body: { integration: 'wordpress', fields: {} },
    });
    expect(missing.status).toBe(400);

    const wrong = await connectBlog(one, 'blog-one.fake.test', { password: 'other' });
    expect(wrong.status).toBe(409);
    expect(wrong.body.msg).toMatch(/WordPress rejected the login/);
    expect((await call('GET', `${API}/integrations`, { org: one })).body).toEqual([]);

    const notFields = await call('POST', `${API}/integrations/connect-fields`, {
      org: one,
      body: { integration: 'facebook', fields: {} },
    });
    expect(notFields).toMatchObject({
      status: 400,
      body: { code: 'wrong_connection_type' },
    });
  });

  it('connects, and says the state of the connection', async () => {
    const connected = await connectBlog(one, 'blog-one.fake.test');
    expect(connected.status).toBe(200);
    expect(connected.body).toMatchObject({
      identifier: 'wordpress',
      name: 'Blog blog-one.fake.test',
      disabled: false,
      refreshNeeded: false,
      inBetweenSteps: false,
      // WordPress never expires
      tokenExpiration: null,
    });
    blogOne = connected.body.id;
    blogTwo = (await connectBlog(two, 'blog-two.fake.test')).body.id;

    const again = await connectBlog(one, 'blog-one.fake.test');
    expect(again.body.id).toBe(blogOne);

    const [listed] = (await call('GET', `${API}/integrations`, { org: one })).body;
    expect(listed).toMatchObject({
      id: blogOne,
      refreshNeeded: false,
      inBetweenSteps: false,
      tokenExpiration: null,
      disabled: false,
    });
    expect((await call('GET', `${API}/organizations/${one}`)).body.channels).toBe(1);
  });
});

describe('connecting with OAuth', () => {
  let page: string;

  it('only comes back to the allowed origins', async () => {
    for (const redirectUrl of [
      'https://evil.fake.test/callback',
      'http://creatia.fake.test/callback',
      'https://creatia.fake.test.evil.test/callback',
      'https://creatia.fake.test:8443/callback',
      'https://user:pass@creatia.fake.test/callback',
      'https://creatia.fake.test/callback#fragment',
      'javascript:alert(1)',
      'nothing',
    ]) {
      const reply = await authorize(one, { redirectUrl });
      expect([redirectUrl, reply.status, reply.body.code]).toEqual([
        redirectUrl,
        400,
        'redirect_not_allowed',
      ]);
    }

    // the route of upstream follows the same list
    const upstream = (redirectUrl: string) =>
      call('POST', `${API}/integrations/connect`, {
        org: one,
        body: { integration: 'facebook', redirectUrl },
      });
    expect((await upstream('https://evil.fake.test/')).status).toBe(400);
    expect((await upstream(REDIRECT)).status).toBe(201);
  });

  it('refuses a network that cannot connect this way', async () => {
    expect((await authorize(one, { state: 'short' })).status).toBe(400);
    expect((await authorize(one, { integration: 'x' })).body.code).toBe(
      'network_not_configured'
    );
    expect((await authorize(one, { integration: 'wordpress' })).body.code).toBe(
      'wrong_connection_type'
    );
    expect((await authorize(one, { integration: 'pinterest' })).body.code).toBe(
      'network_not_available'
    );
  });

  it('comes back with an error when the person cancels', async () => {
    const { url } = (await authorize(one)).body;
    expect(url).toMatch(/^https:\/\/www\.facebook\.com\//);
    expect(await comeBack(url, { error: 'access_denied' })).toEqual({
      from: 'wizard',
      status: 'error',
      error: 'access_denied',
      integration: 'facebook',
      state: 'state-that-creatia-made-up',
    });
  });

  it('connects a page without the panel, and never shows its token', async () => {
    const { url } = (await authorize(one)).body;
    const result = await comeBack(url);
    expect(result).toMatchObject({
      status: 'select',
      integration: 'facebook',
      state: 'state-that-creatia-made-up',
    });
    page = result.integrationId;

    // loading the callback again is not a second connection nor an error
    expect(await comeBack(url)).toEqual(result);

    expect((await call('GET', `${API}/integrations/${page}`, { org: one })).body).toMatchObject({
      inBetweenSteps: true,
      identifier: 'facebook',
    });

    const { options } = (
      await call('GET', `${API}/integrations/${page}/options`, { org: one })
    ).body;
    expect(options.map((o: any) => [o.id, o.name, o.disabledReason])).toEqual([
      ['page-1', 'Page page-1', null],
      ['page-2', 'Page page-2', null],
      ['page-without-permission', 'Not granted', 'not_granted'],
    ]);

    const choose = (optionId: string) =>
      call('POST', `${API}/integrations/${page}/options`, {
        org: one,
        body: { optionId },
      });
    expect((await choose('page-of-somebody-else')).status).toBe(404);
    expect((await choose('page-without-permission')).body.code).toBe(
      'option_not_granted'
    );

    const chosen = await choose('page-1');
    expect(chosen.status).toBe(200);
    expect(chosen.body).toMatchObject({
      id: page,
      internalId: 'page-1',
      name: 'Page page-1',
      inBetweenSteps: false,
      refreshNeeded: false,
    });
    expect(new Date(chosen.body.tokenExpiration).getTime()).toBeGreaterThan(Date.now());

    const stored = await prisma.integration.findUnique({ where: { id: page } });
    expect(stored!.token).toBe(secrets.facebookPageToken);

    expect((await choose('page-1')).body.code).toBe('selection_not_needed');
  });

  it('lists the options again when they are not saved anymore', async () => {
    const { integrationId } = await comeBack((await authorize(two)).body.url);
    const path = `${API}/integrations/${integrationId}/options`;
    const saved = (await call('GET', path, { org: two })).body;

    const { Redis } = await import('ioredis');
    const redis = new Redis(process.env.REDIS_URL!);
    expect(await redis.get(`platformOptions:${integrationId}`)).not.toContain('EAA');
    await redis.del(`platformOptions:${integrationId}`);
    redis.disconnect();

    expect((await call('GET', path, { org: two })).body).toEqual(saved);
  });

  it('keeps the channel when its page is chosen again', async () => {
    const { integrationId } = await comeBack((await authorize(one)).body.url);
    expect(integrationId).not.toBe(page);
    const chosen = await call('POST', `${API}/integrations/${integrationId}/options`, {
      org: one,
      body: { optionId: 'page-1' },
    });
    expect(chosen.body.id).toBe(page);
    expect((await call('GET', `${API}/integrations/${integrationId}`, { org: one })).status).toBe(404);
  });

  it('connects the same channel again', async () => {
    await prisma.integration.update({
      where: { id: page },
      data: { refreshNeeded: true },
    });
    const { url } = (await authorize(one, { refresh: page })).body;
    expect(await comeBack(url)).toMatchObject({
      status: 'connected',
      integrationId: page,
    });
    expect((await call('GET', `${API}/integrations/${page}`, { org: one })).body).toMatchObject({
      refreshNeeded: false,
      inBetweenSteps: false,
    });
  });

  it('comes back with an error when it is another account', async () => {
    const { url } = (await authorize(one, { refresh: page })).body;
    networks.facebookPages = ['page-2'];
    const result = await comeBack(url);
    networks.facebookPages = ['page-1', 'page-2'];
    expect(result).toMatchObject({ status: 'error', error: 'connect_failed' });
    expect(result.message).toMatch(/Page not found/);

    // the link was used
    expect((await comeBack(url)).error).toBe('link_expired');
  });

  it('refuses the channel of another network or organization', async () => {
    expect((await authorize(one, { refresh: blogOne })).status).toBe(400);
    expect((await authorize(two, { refresh: page })).status).toBe(404);
  });
});

describe('connecting Telegram', () => {
  it('with the word that was sent from the chat', async () => {
    const start = await call('POST', `${API}/integrations/telegram/start`, {
      org: one,
      body: {},
    });
    expect(start.body).toMatchObject({ botName: 'fake_bot', expiresIn: 900 });
    const check = (org: string) =>
      call('POST', `${API}/integrations/telegram/check`, {
        org,
        body: { token: start.body.token },
      });

    networks.telegramMessages = [{ update_id: 1, text: '/connect other', chat: -5 }];
    expect((await check(one)).body).toEqual({ status: 'waiting' });
    expect((await check(two)).status).toBe(404);

    networks.telegramMessages.push({
      update_id: 2,
      text: start.body.command,
      chat: -1001,
    });
    const connected = await check(one);
    expect(connected.body).toMatchObject({
      status: 'connected',
      integration: { identifier: 'telegram', name: 'Channel' },
    });
    expect((await check(one)).status).toBe(404);
    await call('DELETE', `${API}/integrations/${connected.body.integration.id}`, {
      org: one,
    });
  });
});

describe('channel settings', () => {
  const put = (path: string, body: object, org = one) =>
    call('PUT', `${API}/integrations/${path}`, { org, body });

  it('name, group, posting times, on and off', async () => {
    expect((await put(`${blogOne}/name`, { name: 'My blog' })).body).toMatchObject({
      name: 'My blog',
      originalName: 'Blog blog-one.fake.test',
    });

    const grouped = (await put(`${blogOne}/group`, { name: 'North' })).body;
    expect(grouped.customer.name).toBe('North');
    const renamed = await call('PUT', `${API}/groups/${grouped.customer.id}`, {
      org: one,
      body: { name: 'South' },
    });
    expect(renamed.body).toEqual({ id: grouped.customer.id, name: 'South' });
    expect((await put(`${blogOne}/group`, {})).body.customer).toBeNull();
    expect(
      (await put(`${blogOne}/group`, { group: grouped.customer.id })).body.customer.name
    ).toBe('South');
    expect((await put(`${blogOne}/group`, { group: 'nope' })).status).toBe(404);

    expect((await put(`${blogOne}/times`, { time: [{ time: 600 }] })).body.time).toEqual([
      { time: 600 },
    ]);
    expect((await put(`${blogOne}/times`, { time: 'x' })).status).toBe(400);
    expect(
      (await call('GET', `${API}/find-slot`, { org: one })).body.date
    ).toMatch(/T10:00:00$/);

    const toggle = (action: string) =>
      call('POST', `${API}/integrations/${blogOne}/${action}`, { org: one });
    expect((await toggle('disable')).body.disabled).toBe(true);
    expect((await toggle('enable')).body.disabled).toBe(false);

    expect((await put(`${blogOne}/nickname`, { name: 'x' })).status).toBe(400);
  });

  it('the settings of the network and its plugs', async () => {
    const x = await prisma.integration.create({
      data: {
        organizationId: one,
        internalId: 'x-1',
        name: 'X',
        providerIdentifier: 'x',
        type: 'social',
        token: 'token',
        additionalSettings: JSON.stringify([
          { title: 'Verified', description: 'd', type: 'checkbox', value: false },
        ]),
      },
    });
    const changed = await put(`${x.id}/settings`, {
      settings: [{ title: 'Verified', value: true }],
    });
    expect(changed.body.additionalSettings).toEqual([
      { title: 'Verified', description: 'd', type: 'checkbox', value: true },
    ]);
    expect(
      (await put(`${x.id}/settings`, { settings: [{ title: 'Other', value: 1 }] })).status
    ).toBe(400);

    const all = (await call('GET', `${API}/plugs`, { org: one })).body.plugs;
    expect(all.map((n: any) => n.identifier)).toContain('x');

    const plugsPath = `${API}/integrations/${x.id}/plugs`;
    const { available, configured, internal } = (await call('GET', plugsPath, { org: one })).body;
    expect(configured).toEqual([]);
    expect(Array.isArray(internal)).toBe(true);
    const plug = available[0];
    const fields = plug.fields.map((f: any) => ({
      name: f.name,
      value: f.type === 'number' ? '100' : 'Some longer text',
    }));

    expect(
      (await call('POST', plugsPath, { org: one, body: { func: 'token', fields } })).status
    ).toBe(400);
    expect(
      (await call('POST', plugsPath, { org: one, body: { func: plug.methodName, fields: [] } })).status
    ).toBe(400);
    const saved = await call('POST', plugsPath, {
      org: one,
      body: { func: plug.methodName, fields },
    });
    expect(saved.body).toMatchObject({ func: plug.methodName, activated: true, fields });
    const off = await call('PUT', `${plugsPath}/${saved.body.id}/active`, {
      org: one,
      body: { active: false },
    });
    expect(off.body.activated).toBe(false);

    expect(
      (await call('POST', `${API}/integrations/${x.id}/mentions`, { org: one, body: { query: 'a' } })).status
    ).toBe(200);
  });
});

describe('what an organization keeps', () => {
  it('tags', async () => {
    const tag = (await call('POST', `${API}/tags`, { org: one, body: { name: 'Sale', color: '#f00' } })).body;
    expect((await call('PUT', `${API}/tags/${tag.id}`, { org: one, body: { name: 'Sales', color: '#0f0' } })).body).toEqual({
      id: tag.id,
      name: 'Sales',
      color: '#0f0',
    });
    expect((await call('GET', `${API}/tags`, { org: one })).body.tags).toHaveLength(1);
    expect((await call('GET', `${API}/tags`, { org: two })).body.tags).toHaveLength(0);
    expect((await call('DELETE', `${API}/tags/${tag.id}`, { org: one })).body.deleted).toBe(true);
    expect((await call('GET', `${API}/tags`, { org: one })).body.tags).toHaveLength(0);
  });

  it('sets', async () => {
    const set = (await call('POST', `${API}/sets`, { org: one, body: { name: 'A', content: '{}' } })).body;
    expect((await call('PUT', `${API}/sets/${set.id}`, { org: one, body: { name: 'B', content: '{}' } })).body.name).toBe('B');
    expect((await call('GET', `${API}/sets`, { org: one })).body.sets).toHaveLength(1);
    expect((await call('DELETE', `${API}/sets/${set.id}`, { org: one })).body.deleted).toBe(true);
    expect((await call('GET', `${API}/sets`, { org: one })).body.sets).toHaveLength(0);
  });

  it('signatures, with only one default', async () => {
    const create = async (content: string, autoAdd: boolean) =>
      (await call('POST', `${API}/signatures`, { org: one, body: { content, autoAdd } })).body;
    const first = await create('first', true);
    const second = await create('second', true);
    expect((await call('GET', `${API}/signatures/default`, { org: one })).body.signature.id).toBe(second.id);
    await call('PUT', `${API}/signatures/${first.id}`, { org: one, body: { content: 'first', autoAdd: true } });
    expect((await call('GET', `${API}/signatures/default`, { org: one })).body.signature.id).toBe(first.id);
    await call('DELETE', `${API}/signatures/${first.id}`, { org: one });
    expect((await call('GET', `${API}/signatures`, { org: one })).body.signatures).toHaveLength(1);
    expect((await call('GET', `${API}/signatures/default`, { org: one })).body.signature).toBeNull();
  });

  it('autoposts', async () => {
    const body = {
      title: 'Feed',
      url: 'https://93.184.216.34/feed.xml',
      onSlot: false,
      syncLast: false,
      active: false,
      addPicture: false,
      generateContent: false,
      content: 'New:',
      integrations: [{ id: blogOne }],
    };
    const autopost = (await call('POST', `${API}/autoposts`, { org: one, body })).body;
    expect(autopost).toMatchObject({ title: 'Feed', active: false, integrations: [{ id: blogOne }] });
    expect((await call('PUT', `${API}/autoposts/${autopost.id}`, { org: one, body: { ...body, title: 'Feed 2' } })).body.title).toBe('Feed 2');
    expect((await call('PUT', `${API}/autoposts/${autopost.id}/active`, { org: one, body: { active: true } })).body.active).toBe(true);
    expect((await call('GET', `${API}/autoposts`, { org: one })).body.autoposts[0].active).toBe(true);
    expect(
      (await call('POST', `${API}/autoposts`, { org: one, body: { ...body, integrations: [{ id: blogTwo }] } })).status
    ).toBe(404);
    expect((await call('POST', `${API}/autoposts`, { org: one, body: { ...body, url: 'http://127.0.0.1/' } })).status).toBe(400);
    expect((await call('DELETE', `${API}/autoposts/${autopost.id}`, { org: one })).body.deleted).toBe(true);
  });

  it('webhooks', async () => {
    const body = {
      name: 'Hook',
      url: 'https://93.184.216.34/hook',
      integrations: [{ id: blogOne }],
    };
    const webhook = (await call('POST', `${API}/webhooks`, { org: one, body })).body;
    expect(webhook).toMatchObject({ name: 'Hook', integrations: [{ id: blogOne }] });
    expect((await call('PUT', `${API}/webhooks/${webhook.id}`, { org: one, body: { ...body, integrations: [] } })).body.integrations).toEqual([]);
    expect(
      (await call('POST', `${API}/webhooks`, { org: one, body: { ...body, integrations: [{ id: blogTwo }] } })).status
    ).toBe(404);
    expect((await call('POST', `${API}/webhooks`, { org: one, body: { ...body, url: 'http://10.0.0.1/' } })).status).toBe(400);

    await prisma.webhooks.update({
      where: { id: webhook.id },
      data: { url: 'http://creatia.fake.test/hook' },
    });
    const before = networks.events.length;
    expect((await call('POST', `${API}/webhooks/${webhook.id}/test`, { org: one })).body).toEqual({
      delivered: true,
      status: 200,
    });
    expect(networks.events.length).toBe(before + 1);
    networks.events.pop();
    expect((await call('DELETE', `${API}/webhooks/${webhook.id}`, { org: one })).body.deleted).toBe(true);
  });

  it('the short link preference', async () => {
    const path = `${API}/settings/shortlink`;
    expect((await call('GET', path, { org: one })).body).toEqual({ shortlink: 'ASK' });
    expect((await call('PUT', path, { org: one, body: { shortlink: 'NO' } })).body).toEqual({ shortlink: 'NO' });
    expect((await call('PUT', path, { org: one, body: { shortlink: 'x' } })).status).toBe(400);
    expect((await call('GET', path, { org: two })).body).toEqual({ shortlink: 'ASK' });
  });
});

describe('publishing', () => {
  let published: string;

  const create = async (org: string, body: object): Promise<string> => {
    const reply = await call('POST', `${API}/posts`, { org, body });
    expect(reply.status).toBe(201);
    return reply.body[0].postId;
  };
  const get = async (id: string, org = one) =>
    (await call('GET', `${API}/posts/${id}`, { org })).body;
  const inState = (id: string, state: string, org = one) =>
    until(`post ${id} in ${state}`, async () => {
      const post = await get(id, org);
      return post.state === state && post;
    });

  it('tells Creatia, signed, and insists until it answers', async () => {
    networks.failNextEvents = 1;
    const tag = (await call('POST', `${API}/tags`, { org: one, body: { name: 'News', color: '#00f' } })).body;
    published = await create(
      one,
      blogPost(blogOne, 'Published', { tags: [{ value: 'News', label: 'News' }] })
    );
    const event = await until('post.published', () =>
      eventOf('post.published', 'postId', published)
    );
    expect(networks.failNextEvents).toBe(0);

    const timestamp = String(event.headers['x-postiz-timestamp']);
    expect(event.headers['x-postiz-signature']).toBe(
      `sha256=${createHmac('sha256', process.env.CREATIA_EVENTS_SECRET!)
        .update(`${timestamp}.${event.raw}`)
        .digest('hex')}`
    );
    expect(Math.abs(Date.now() / 1000 - Number(timestamp))).toBeLessThan(60);
    expect(event.headers['x-postiz-event']).toBe('post.published');
    expect(event.headers['x-postiz-event-id']).toBe(event.body.id);

    const post = await get(published);
    expect(event.body).toEqual({
      id: expect.any(String),
      type: 'post.published',
      occurredAt: expect.any(String),
      orgId: one,
      externalId: 'client-1',
      integrationId: blogOne,
      integration: 'wordpress',
      postId: published,
      group: post.group,
      state: 'PUBLISHED',
      error: null,
      errorCode: null,
      releaseURL: expect.stringMatching(/^http:\/\/blog-one\.fake\.test\/post-/),
      publishDate: expect.any(String),
    });

    expect(post).toMatchObject({
      state: 'PUBLISHED',
      error: null,
      releaseURL: event.body.releaseURL,
      integration: { id: blogOne, identifier: 'wordpress', name: 'My blog' },
      tags: [{ id: tag.id, name: 'News' }],
      settings: { title: 'Published', type: 'posts' },
    });
    expect(post.thread).toHaveLength(1);
    expect((await call('GET', `${API}/posts/${published}/release-url`, { org: one })).body.releaseURL).toBe(post.releaseURL);
    expect((await call('GET', `${API}/posts/${published}/statistics`, { org: one })).status).toBe(200);
  });

  it('tells why a post was rejected', async () => {
    networks.blogAnswer['blog-one.fake.test'] = 'forbidden';
    const id = await create(one, blogPost(blogOne, 'Rejected'));
    const { body } = await until('post.failed', () => eventOf('post.failed', 'postId', id));
    networks.blogAnswer = {};
    expect(body).toMatchObject({
      externalId: 'client-1',
      state: 'ERROR',
      errorCode: 'rejected',
      error: 'The connect user has insufficient permissions to create posts',
      releaseURL: null,
    });

    const failed = (await call('GET', `${API}/posts/list?state=ERROR`, { org: one })).body;
    expect(failed.posts.map((p: any) => [p.id, p.errorCode])).toEqual([[id, 'rejected']]);
    expect((await call('GET', `${API}/posts/list`, { org: one })).body.total).toBe(2);
    expect((await call('GET', `${API}/posts/list?state=NOPE`, { org: one })).status).toBe(400);
  });

  it('tells that a channel has to be connected again', async () => {
    networks.blogAnswer['blog-two.fake.test'] = 'expired';
    const id = await create(two, blogPost(blogTwo, 'Expired'));
    const channel = await until('channel.reconnect_needed', () =>
      eventOf('channel.reconnect_needed', 'integrationId', blogTwo)
    );
    expect(channel.body).toMatchObject({
      orgId: two,
      externalId: 'client-2',
      integration: 'wordpress',
      postId: null,
      state: 'RECONNECT_NEEDED',
      errorCode: 'channel_reconnect_needed',
    });
    const failed = await until('post.failed', () => eventOf('post.failed', 'postId', id));
    expect(failed.body.errorCode).toBe('channel_reconnect_needed');
    networks.blogAnswer = {};

    const path = `${API}/integrations/${blogTwo}`;
    expect((await call('GET', path, { org: two })).body.refreshNeeded).toBe(true);
    const again = await call('POST', `${API}/integrations/connect-fields`, {
      org: two,
      body: {
        integration: 'wordpress',
        refresh: blogTwo,
        fields: {
          domain: 'http://blog-two.fake.test',
          username: 'editor',
          password: secrets.blogPassword,
        },
      },
    });
    expect(again.body).toMatchObject({ id: blogTwo, refreshNeeded: false });

    // another account does not take the place of the channel
    const other = await call('POST', `${API}/integrations/connect-fields`, {
      org: two,
      body: {
        integration: 'wordpress',
        refresh: blogTwo,
        fields: {
          domain: 'http://blog-one.fake.test',
          username: 'editor',
          password: secrets.blogPassword,
        },
      },
    });
    expect(other.status).toBe(409);
  });

  it('never publishes a post again without being told to', async () => {
    const path = `${API}/posts/${published}/date`;
    const refused = await call('PUT', path, { org: one, body: { date: inSeconds(1) } });
    expect(refused).toMatchObject({ status: 409, body: { code: 'republish_required' } });
    expect((await call('PUT', path, { org: one, body: { date: 'tomorrow' } })).status).toBe(400);
  });

  it('moves a scheduled post to another date', async () => {
    const id = await create(
      one,
      blogPost(blogOne, 'Moved', { type: 'schedule', date: inSeconds(3600) })
    );
    expect((await get(id)).state).toBe('QUEUE');
    const moved = await call('PUT', `${API}/posts/${id}/date`, {
      org: one,
      body: { date: inSeconds(5) },
    });
    expect(moved.body).toMatchObject({ id, state: 'QUEUE' });
    await inState(id, 'PUBLISHED');
    expect(networks.blogPosts.filter((p) => p.title === 'Moved')).toHaveLength(1);
  });

  it('validates without creating', async () => {
    const { posts } = blogPost(blogOne, 'x');
    const reply = await call('POST', `${API}/posts/validate`, { org: one, body: { posts } });
    expect(reply.body.posts[0]).toMatchObject({ id: blogOne, valid: false });
    expect(
      (await call('POST', `${API}/posts/validate`, { org: two, body: { posts } })).status
    ).toBe(400);
  });

  it('keeps comments', async () => {
    const path = `${API}/posts/${published}/comments`;
    expect((await call('POST', path, { org: one, body: { content: 'Hi' } })).status).toBe(400);
    const comment = await call('POST', path, {
      org: one,
      body: { content: 'Change the picture', displayName: 'Ana' },
    });
    expect(comment.body).toMatchObject({ content: 'Change the picture', name: 'Ana' });
    const resolved = await call('PUT', `${API}/comments/${comment.body.id}/resolve`, {
      org: one,
      body: { resolved: true },
    });
    expect(resolved.body.resolvedAt).not.toBeNull();
    expect((await call('GET', path, { org: one })).body.comments).toHaveLength(1);
  });

  describe('of a paused organization', () => {
    it('stops, and so does connecting', async () => {
      const link = (await authorize(one)).body.url;
      const id = await create(
        one,
        blogPost(blogOne, 'Paused', { type: 'schedule', date: inSeconds(15) })
      );
      const paused = await call('POST', `${API}/organizations/${one}/pause`);
      expect(paused.body).toMatchObject({ paused: true });
      expect((await call('POST', `${API}/organizations/${one}/pause`)).body.pausedAt).toBe(
        paused.body.pausedAt
      );

      const refused = [
        await authorize(one),
        await connectBlog(one, 'blog-one.fake.test'),
        await call('POST', `${API}/integrations/telegram/start`, { org: one, body: {} }),
        await call('POST', `${API}/integrations/connect`, { org: one, body: { integration: 'facebook' } }),
        await call('GET', `${API}/social/facebook`, { org: one }),
      ];
      expect(refused.map(({ status, body }) => [status, body.code])).toEqual(
        Array(5).fill([409, 'organization_paused'])
      );
      // a link that was given before the pause
      expect((await comeBack(link)).error).toBe('organization_paused');

      const post = await inState(id, 'ERROR');
      expect(post.errorCode).toBe('organization_paused');
      const { body } = await until('post.failed', () => eventOf('post.failed', 'postId', id));
      expect(body.errorCode).toBe('organization_paused');
      expect(networks.blogPosts.some((p) => p.title === 'Paused')).toBe(false);

      // the other client keeps publishing
      const other = await create(two, blogPost(blogTwo, 'Not paused'));
      await inState(other, 'PUBLISHED', two);

      const resumed = await call('POST', `${API}/organizations/${one}/resume`);
      expect(resumed.body).toMatchObject({ paused: false, pausedAt: null });
      expect((await authorize(one)).status).toBe(200);

      // nothing goes out late on its own, only when Creatia asks for it
      expect((await get(id)).state).toBe('ERROR');
      await call('PUT', `${API}/posts/${id}/date`, {
        org: one,
        body: { date: inSeconds(2), republish: true },
      });
      await inState(id, 'PUBLISHED');
      expect(networks.blogPosts.filter((p) => p.title === 'Paused')).toHaveLength(1);
    });
  });
});

describe('an id of another organization', () => {
  // Every route of the platform API with an id, called by client two with the
  // ids of client one
  const upstream = [
    'GET /find-slot/{id}',
    'DELETE /posts/{id}',
    'DELETE /posts/group/{group}',
    'GET /media/{id}/status',
    'GET /social/{integration}',
    'GET /debug/posts/{id}',
    'GET /clipping/{id}',
    'DELETE /integrations/{id}',
    'GET /integration-settings/{id}',
    'GET /posts/{id}/missing',
    'PUT /posts/{id}/settings',
    'PUT /posts/{id}/attachments',
    'PUT /posts/{id}/status',
    'PUT /posts/{id}/release-id',
    'GET /analytics/{integration}',
    'GET /analytics/post/{postId}',
    'POST /integration-trigger/{id}',
  ];

  it('is a 404 in every route, and changes nothing', async () => {
    const create = async (path: string, body: object) =>
      (await call('POST', API + path, { org: one, body })).body.id as string;
    const post = (await call('GET', `${API}/posts/list?state=PUBLISHED`, { org: one })).body.posts[0].id;
    const channel = blogOne;
    const x = (await prisma.integration.findFirst({ where: { organizationId: one, providerIdentifier: 'x' } }))!.id;
    const plug = (await prisma.plugs.findFirst({ where: { integrationId: x } }))!.id;
    const pending = (await comeBack((await authorize(one)).body.url)).integrationId;
    const feed = {
      title: 'Feed', url: 'https://93.184.216.34/f', onSlot: false, syncLast: false, active: false,
      addPicture: false, generateContent: false, integrations: [] as unknown[],
    };
    const hook = { name: 'Hook', url: 'https://93.184.216.34/h', integrations: [] as unknown[] };
    const tag = await create('/tags', { name: 'T', color: 'c' });
    const set = await create('/sets', { name: 'S', content: 'c' });
    const signature = await create('/signatures', { content: 'S', autoAdd: false });
    const autopost = await create('/autoposts', feed);
    const webhook = await create('/webhooks', hook);
    const comment = await create(`/posts/${post}/comments`, { content: 'c', displayName: 'n' });
    const group = (await call('GET', `${API}/groups`, { org: one })).body[0].id;

    const routes: Record<string, [string, unknown?]> = {
      'GET /integrations/{id}': [`/integrations/${channel}`],
      'GET /integrations/{id}/options': [`/integrations/${pending}/options`],
      'POST /integrations/{id}/options': [`/integrations/${pending}/options`, { optionId: 'page-1' }],
      'PUT /integrations/{id}/name': [`/integrations/${channel}/name`, { name: 'x' }],
      'PUT /integrations/{id}/nickname': [`/integrations/${channel}/nickname`, { name: 'x' }],
      'PUT /integrations/{id}/group': [`/integrations/${channel}/group`, { name: 'x' }],
      'PUT /integrations/{id}/times': [`/integrations/${channel}/times`, { time: [] }],
      'PUT /integrations/{id}/settings': [`/integrations/${x}/settings`, { settings: [{ title: 'Verified', value: false }] }],
      'POST /integrations/{id}/enable': [`/integrations/${channel}/enable`, {}],
      'POST /integrations/{id}/disable': [`/integrations/${channel}/disable`, {}],
      'POST /integrations/{id}/mentions': [`/integrations/${x}/mentions`, { query: 'a' }],
      'GET /integrations/{id}/plugs': [`/integrations/${x}/plugs`],
      'POST /integrations/{id}/plugs': [`/integrations/${x}/plugs`, { func: 'autoRepostPost', fields: [] }],
      'PUT /integrations/{id}/plugs/{plugId}/active': [`/integrations/${x}/plugs/${plug}/active`, { active: true }],
      'PUT /groups/{id}': [`/groups/${group}`, { name: 'x' }],
      'GET /posts/{id}': [`/posts/${post}`],
      'PUT /posts/{id}/date': [`/posts/${post}/date`, { date: inSeconds(60), republish: true }],
      'GET /posts/{id}/statistics': [`/posts/${post}/statistics`],
      'GET /posts/{id}/release-url': [`/posts/${post}/release-url`],
      'GET /posts/{id}/comments': [`/posts/${post}/comments`],
      'POST /posts/{id}/comments': [`/posts/${post}/comments`, { content: 'x', displayName: 'x' }],
      'PUT /comments/{id}/resolve': [`/comments/${comment}/resolve`, { resolved: true }],
      'PUT /tags/{id}': [`/tags/${tag}`, { name: 'x', color: 'x' }],
      'DELETE /tags/{id}': [`/tags/${tag}`],
      'PUT /sets/{id}': [`/sets/${set}`, { name: 'x', content: 'x' }],
      'DELETE /sets/{id}': [`/sets/${set}`],
      'PUT /signatures/{id}': [`/signatures/${signature}`, { content: 'x', autoAdd: false }],
      'DELETE /signatures/{id}': [`/signatures/${signature}`],
      'PUT /autoposts/{id}': [`/autoposts/${autopost}`, { ...feed, title: 'x' }],
      'PUT /autoposts/{id}/active': [`/autoposts/${autopost}/active`, { active: true }],
      'DELETE /autoposts/{id}': [`/autoposts/${autopost}`],
      'PUT /webhooks/{id}': [`/webhooks/${webhook}`, { ...hook, name: 'x' }],
      'DELETE /webhooks/{id}': [`/webhooks/${webhook}`],
      'POST /webhooks/{id}/test': [`/webhooks/${webhook}/test`, {}],
    };

    // a route that is added without its case here fails this test
    const { paths } = await (await fetch(`${BACKEND}/docs-json`)).json();
    const documented = Object.entries(paths as Record<string, object>)
      .filter(([path]) => path.startsWith(API) && path.includes('{'))
      .flatMap(([path, methods]) =>
        Object.keys(methods).map((method) => `${method.toUpperCase()} ${path.slice(API.length)}`)
      )
      .filter((route) => !route.includes('/organizations/') && !upstream.includes(route));
    expect(documented.sort()).toEqual(Object.keys(routes).sort());

    const snapshot = async () => {
      const own = { where: { organizationId: one }, orderBy: { id: 'asc' } } as const;
      return JSON.stringify([
        await prisma.integration.findMany(own),
        await prisma.post.findMany(own),
        await prisma.plugs.findMany(own),
        await prisma.comments.findMany(own),
        await prisma.sets.findMany(own),
        await prisma.signatures.findMany(own),
        await prisma.autoPost.findMany(own),
        await prisma.webhooks.findMany(own),
        await prisma.tags.findMany({ where: { orgId: one }, orderBy: { id: 'asc' } }),
        await prisma.customer.findMany({ where: { orgId: one }, orderBy: { id: 'asc' } }),
      ]);
    };
    const rowsOfTwo = async () => [
      await prisma.sets.count({ where: { organizationId: two } }),
      await prisma.signatures.count({ where: { organizationId: two } }),
      await prisma.autoPost.count({ where: { organizationId: two } }),
      await prisma.webhooks.count({ where: { organizationId: two } }),
      await prisma.plugs.count({ where: { organizationId: two } }),
    ];

    const before = [await snapshot(), await rowsOfTwo()];
    const statuses: Record<string, number> = {};
    for (const [route, [path, body]] of Object.entries(routes)) {
      statuses[route] = (await call(route.split(' ')[0], API + path, { org: two, body })).status;
    }
    expect(statuses).toEqual(
      Object.fromEntries(Object.keys(routes).map((route) => [route, 404]))
    );
    expect([await snapshot(), await rowsOfTwo()]).toEqual(before);

    // the routes of upstream that answered a 500
    for (const [method, path] of [
      ['DELETE', `/integrations/${channel}`],
      ['PUT', `/posts/${post}/release-id`],
    ]) {
      expect((await call(method, API + path, { org: two, body: { releaseId: '1' } })).status).toBe(404);
    }
    expect(await snapshot()).toBe(before[0]);
  });
});

describe('deleting an organization', () => {
  it('waits until it has no channels, and it can come back', async () => {
    const path = `${API}/organizations/${two}`;
    const refused = await call('DELETE', path);
    expect(refused).toMatchObject({
      status: 409,
      body: { code: 'organization_has_channels' },
    });

    for (const { id } of (await call('GET', `${API}/integrations`, { org: two })).body) {
      expect((await call('DELETE', `${API}/integrations/${id}`, { org: two })).status).toBe(200);
    }
    const link = (await authorize(two)).body.url;
    expect((await call('DELETE', path)).body).toEqual({ id: two, deleted: true });
    expect((await call('GET', path)).status).toBe(404);
    expect((await call('GET', `${API}/integrations`, { org: two })).status).toBe(404);
    expect((await call('GET', `${API}/organizations`)).body.total).toBe(1);
    expect((await call('GET', `${API}/organizations?includeDeleted=true`)).body.total).toBe(2);
    // a link that was given before
    expect((await comeBack(link)).status).toBe('error');
    expect(await prisma.integration.count({ where: { organizationId: two, deletedAt: null } })).toBe(0);

    const back = await call('POST', `${API}/organizations`, {
      body: { name: 'Client two again', externalId: 'client-2' },
    });
    expect(back.body).toMatchObject({ id: two, created: false, name: 'Client two again', deletedAt: null });
  });
});

describe('the events', () => {
  it('never carried a token', () => {
    expect(networks.events.length).toBeGreaterThan(5);
    for (const { raw } of networks.events) {
      assertNoSecrets('an event', raw);
    }
  });
});
