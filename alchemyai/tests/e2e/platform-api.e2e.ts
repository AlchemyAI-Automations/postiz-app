// The platform API (alchemyai/PLATFORM_API.md) as Creatia uses it: over http,
// against the real backend and workflows. Only the networks are fake.
jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: () => ({}) },
}));

import { createHmac } from 'node:crypto';
import { Redis } from 'ioredis';
import {
  API,
  assertNoSecrets,
  authorize,
  blogPost,
  call,
  CLIENT_KEY,
  comeBack,
  confirm,
  connectBlog,
  create,
  eventOf,
  getPost,
  inSeconds,
  inState,
  insertChannel,
  makePost,
  networks,
  newOrganization,
  NORMAL_KEY,
  prisma,
  published,
  REDIRECT,
  setUp,
  STATE,
  stateOf,
  SUPER_KEY,
  tearDown,
  until,
} from './support';
import { secrets } from './fake.networks';

// Two clients of Creatia, each with a blog
let one: string;
let two: string;
let blogOne: string;
let blogTwo: string;

const redis = new Redis(`${process.env.REDIS_URL}/3`);

let changes: Promise<void>;
const readChanges = async () => {
  const org = await newOrganization('changes');
  const blog = (await connectBlog(org, 'blog-two.fake.test')).body.id;
  const ids: string[] = [];
  for (const title of ['A', 'B', 'C']) {
    ids.push(await create(org, blogPost(blog, `Change ${title}`, { type: 'draft' })));
  }
  const since = new Date(
    (await prisma.post.findUnique({ where: { id: ids[0] } }))!.updatedAt.getTime() - 1
  ).toISOString();
  const read = (query: string) =>
    call('GET', `${API}/posts/changes?limit=1&${query}`, { org });

  // the last minute is left out on purpose
  await until('the first change', async () => (await read(`since=${since}`)).body.posts.length, 90);
  const seen: string[] = [];
  let { body } = await read(`since=${since}`);
  seen.push(body.posts[0].id);
  expect(seen).toEqual([ids[0]]);

  // the one that was just read moves to the end
  await call('PUT', `${API}/posts/${ids[0]}/date`, { org, body: { date: inSeconds(90000) } });
  await until('every change', async () => {
    ({ body } = await read(`cursor=${body.cursor}`));
    seen.push(...body.posts.map((p: any) => p.id));
    return seen.length >= 4;
  }, 90);
  expect(seen).toEqual([ids[0], ids[1], ids[2], ids[0]]);
  const { posts, cursor, hasMore } = (await read(`cursor=${body.cursor}`)).body;
  expect([posts, cursor, hasMore]).toEqual([[], body.cursor, false]);

  expect((await read('cursor=nothing')).status).toBe(400);
  expect((await read('')).status).toBe(400);
  for (const id of ids) {
    await call('DELETE', `${API}/posts/${id}`, { org });
  }
};

beforeAll(async () => {
  await setUp();
  changes = readChanges();
  changes.catch(() => {});
});
afterEach(() => networks.forgetRules());
afterAll(async () => {
  redis.disconnect();
  await tearDown();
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
    const names = list.organizations.map((o: any) => o.externalId);
    expect(names.sort()).toEqual(['changes', 'client-1', 'client-2']);
    expect([list.total, list.hasMore]).toEqual([3, false]);

    const page = (await call('GET', `${API}/organizations?limit=1&page=1`)).body;
    expect(page.organizations).toEqual([list.organizations[1]]);
    expect(page.hasMore).toBe(true);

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
      body: { url: 'https://media.fake.test/original.png', name: 'Original' },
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
      available: true,
      configured: true,
      needsSelection: true,
    });
    expect(byId.instagram.configured).toBe(true);
    expect(byId.x).toMatchObject({ type: 'oauth', configured: true });
    expect(byId.youtube).toMatchObject({ configured: false, needsSelection: true });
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

  // Telegram is on in this instance, and Discord and Lemmy are asked for in
  // EXTRA_NETWORKS
  it('never offer one that does not keep the clients apart', async () => {
    const { networks: list } = (await call('GET', `${API}/networks`, { org: one })).body;
    for (const identifier of ['discord', 'telegram', 'lemmy']) {
      expect(list.filter((n: any) => n.identifier === identifier)).toEqual([
        expect.objectContaining({
          available: false,
          configured: false,
          reason: expect.any(String),
        }),
      ]);
      for (const path of ['authorize', 'connect-fields']) {
        const refused = await call('POST', `${API}/integrations/${path}`, {
          org: one,
          body: { integration: identifier, redirectUrl: REDIRECT, state: STATE, fields: {} },
        });
        expect(refused).toMatchObject({
          status: 400,
          body: { code: 'network_not_available' },
        });
      }
    }
    const { social } = (await call('GET', '/integrations', { key: '' })).body;
    expect(social.map((n: any) => n.identifier)).not.toEqual(
      expect.arrayContaining(['discord'])
    );
    expect(social.map((n: any) => n.identifier)).not.toEqual(
      expect.arrayContaining(['lemmy'])
    );
  });
});

describe('connecting with fields', () => {
  it('checks the fields and the credentials', async () => {
    const invalid = await connectBlog(one, 'blog-one.fake.test', { domain: 'no' });
    expect(invalid).toMatchObject({ status: 400, body: { field: 'domain' } });

    // the password would travel in the clear
    const http = await connectBlog(one, 'blog-one.fake.test', { domain: 'http://blog-one.fake.test' });
    expect(http).toMatchObject({ status: 400, body: { code: 'https_required' } });
    expect(networks.to('blog-one.fake.test')).toEqual([]);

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
  });

  it('leaves the routes of upstream for our own organizations', async () => {
    const connect = (org: string | undefined, redirectUrl: string) =>
      call('POST', `${API}/integrations/connect`, {
        org,
        body: { integration: 'facebook', redirectUrl },
      });
    expect((await connect(one, REDIRECT)).body.code).toBe('use_authorize');
    expect((await call('GET', `${API}/social/facebook`, { org: one })).body.code).toBe('use_authorize');
    // for us they work, with the same list
    expect((await connect(undefined, REDIRECT)).status).toBe(201);
    expect((await connect(undefined, 'https://evil.fake.test/')).status).toBe(400);
  });

  it('refuses a network that cannot connect this way', async () => {
    expect((await authorize(one, { state: 'short' })).status).toBe(400);
    expect((await authorize(one, { integration: 'youtube' })).body.code).toBe('network_not_configured');
    expect((await authorize(one, { integration: 'wordpress' })).body.code).toBe('wrong_connection_type');
    expect((await authorize(one, { integration: 'pinterest' })).body.code).toBe('network_not_available');
  });

  it('comes back with an error when the person cancels, for good', async () => {
    const { url } = (await authorize(one)).body;
    expect(url).toMatch(/^https:\/\/www\.facebook\.com\//);
    const cancelled = {
      from: 'wizard',
      status: 'error',
      error: 'access_denied',
      integration: 'facebook',
      state: STATE,
    };
    expect(await comeBack(url, { error: 'access_denied' })).toEqual(cancelled);

    // the state was used, a code that comes later does not connect anything
    expect(await comeBack(url)).toEqual(cancelled);
    expect(networks.to('graph.facebook.com')).toEqual([]);
  });

  it('has a state that nobody guesses, for one network and one use', async () => {
    const { url } = (await authorize(one)).body;
    const state = stateOf(url);
    expect(state.length).toBeGreaterThanOrEqual(40);

    // with the state of Facebook in the callback of another network
    expect(await comeBack(url, { code: 'ok' }, 'linkedin')).toMatchObject({
      status: 'error',
      error: 'connect_failed',
    });
    expect(networks.to('www.linkedin.com')).toEqual([]);
    expect((await redis.keys(`*${state}*`)).sort()).toEqual([`platformClaim:${state}`, `platformReturn:${state}`]);
  });

  it('runs one of two callbacks that arrive together', async () => {
    const { url } = (await authorize(one)).body;
    const before = networks.to('graph.facebook.com', 'GET', '/me/permissions').length;
    const results = await Promise.all([comeBack(url), comeBack(url), comeBack(url)]);
    expect(networks.to('graph.facebook.com', 'GET', '/me/permissions').length).toBe(before + 1);
    expect(results[0].status).toBe('select');
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
    await call('DELETE', `${API}/integrations/${results[0].integrationId}`, { org: one });
  });

  // a network that takes its time: the second answer never says that it failed
  it('says that a connection goes on when it is asked again meanwhile', async () => {
    const { url } = (await authorize(one)).body;
    let answer = () => {};
    const release = networks.on(async ({ path }) => {
      if (path.endsWith('/me/permissions')) {
        await new Promise<void>((done) => (answer = done));
      }
      return undefined;
    });
    const first = comeBack(url);
    await until('the network', () => networks.to('graph.facebook.com', 'GET', '/me/permissions').length > 1);
    expect(await comeBack(url)).toMatchObject({ status: 'processing', state: STATE });
    answer();
    release();
    const result = await first;
    expect(result.status).toBe('select');
    expect(await comeBack(url)).toEqual(result);
    await call('DELETE', `${API}/integrations/${result.integrationId}`, { org: one });
  });

  it('comes back to Creatia when the permission to connect ran out', async () => {
    const { url } = (await authorize(one)).body;
    const state = stateOf(url);
    expect(await redis.ttl(`platformAuthorization:${state}`)).toBeLessThanOrEqual(3600);
    expect(await redis.ttl(`platformReturn:${state}`)).toBeGreaterThan(20 * 3600);
    await redis.del(`platformAuthorization:${state}`);
    expect(await comeBack(url)).toMatchObject({
      status: 'error',
      error: 'link_expired',
      state: STATE,
    });
  });

  it('connects a page without the panel, and never shows its token', async () => {
    const { url } = (await authorize(one)).body;
    const result = await comeBack(url);
    expect(result).toMatchObject({ status: 'select', integration: 'facebook', state: STATE });
    page = result.integrationId;

    // loading the callback again is not a second connection nor an error
    expect(await comeBack(url)).toEqual(result);

    expect((await call('GET', `${API}/integrations/${page}`, { org: one })).body).toMatchObject({
      inBetweenSteps: true,
      identifier: 'facebook',
      disabled: true,
      confirmed: false,
    });

    // the link works in any browser: until Creatia says that it was the person
    // of its session, nobody goes on with it
    const refused = { status: 409, body: { code: 'not_confirmed' } };
    expect(await call('GET', `${API}/integrations/${page}/options`, { org: one })).toMatchObject(refused);
    expect(await call('POST', `${API}/integrations/${page}/enable`, { org: one })).toMatchObject(refused);
    expect(await confirm(one, page, 'the-state-of-another-session')).toMatchObject({ status: 409, body: { code: 'state_mismatch' } });
    expect((await confirm(two, page)).status).toBe(404);
    expect((await confirm(one, page)).body).toMatchObject({ id: page, confirmed: true, disabled: false });
    expect((await confirm(one, page)).status).toBe(200);

    const { options } = (await call('GET', `${API}/integrations/${page}/options`, { org: one })).body;
    expect(options.map((o: any) => [o.id, o.name, o.disabledReason])).toEqual([
      ['page-1', 'Page page-1', null],
      ['page-2', 'Page page-2', null],
      ['page-without-permission', 'Not granted', 'not_granted'],
    ]);

    const choose = (optionId: string) =>
      call('POST', `${API}/integrations/${page}/options`, { org: one, body: { optionId } });
    expect((await choose('page-of-somebody-else')).status).toBe(404);
    expect((await choose('page-without-permission')).body.code).toBe('option_not_granted');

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
    await confirm(two, integrationId);
    const path = `${API}/integrations/${integrationId}/options`;
    const saved = (await call('GET', path, { org: two })).body;
    expect(saved.options).toHaveLength(3);

    expect(await redis.get(`platformOptions:${integrationId}`)).not.toContain('EAA');
    await redis.del(`platformOptions:${integrationId}`);
    expect((await call('GET', path, { org: two })).body).toEqual(saved);
  });

  it('keeps the channel when its page is chosen again', async () => {
    const { integrationId } = await comeBack((await authorize(one)).body.url);
    expect(integrationId).not.toBe(page);
    await confirm(one, integrationId);
    const chosen = await call('POST', `${API}/integrations/${integrationId}/options`, {
      org: one,
      body: { optionId: 'page-1' },
    });
    expect(chosen.body.id).toBe(page);
    expect((await call('GET', `${API}/integrations/${integrationId}`, { org: one })).status).toBe(404);
  });

  it('connects the same channel again', async () => {
    await prisma.integration.update({ where: { id: page }, data: { refreshNeeded: true } });
    const { url } = (await authorize(one, { refresh: page })).body;
    expect(await comeBack(url)).toMatchObject({ status: 'connected', integrationId: page });
    // it was already here: it only got its credentials
    expect((await call('GET', `${API}/integrations/${page}`, { org: one })).body).toMatchObject({
      refreshNeeded: false,
      inBetweenSteps: false,
      internalId: 'page-1',
      confirmed: true,
      disabled: false,
    });
  });

  // LinkedIn has no page to choose: it would be ready to publish
  it('does not let a new account work, nor keeps it, until it is confirmed', async () => {
    const connect = async () =>
      (await comeBack((await authorize(two, { integration: 'linkedin' })).body.url, undefined, 'linkedin')).integrationId;
    const id = await connect();
    const post = await create(two, makePost(id, 'Not mine', {}));
    expect((await inState(post, 'ERROR', two)).errorCode).toBe('channel_disabled');
    expect(networks.to('api.linkedin.com', 'POST', '/rest/posts')).toEqual([]);

    // nobody came back in a day
    await prisma.platformUnconfirmedChannel.update({ where: { integrationId: id }, data: { createdAt: new Date(Date.now() - 25 * 3600 * 1000) } });
    const { PlatformOrganizationsRepository } = require('@gitroom/nestjs-libraries/platform/platform.organizations.repository');
    const model = { model: prisma };
    await new PlatformOrganizationsRepository(model, model, model).discardUnconfirmedChannels(new Date(Date.now() - 24 * 3600 * 1000));
    expect((await call('GET', `${API}/integrations/${id}`, { org: two })).status).toBe(404);
    expect(await prisma.integration.findUniqueOrThrow({ where: { id } })).toMatchObject({ token: '', refreshToken: '' });

    // the same account again is a new one, and connecting it once more is not
    expect(await connect()).toBe(id);
    expect((await confirm(two, id)).body.disabled).toBe(false);
    expect(await connect()).toBe(id);
    expect((await call('GET', `${API}/integrations/${id}`, { org: two })).body).toMatchObject({ confirmed: true, disabled: false });
    await call('DELETE', `${API}/integrations/${id}`, { org: two });
  });

  it('comes back with an error when it is another account, again and again', async () => {
    const { url } = (await authorize(one, { refresh: page })).body;
    networks.facebookPages = ['page-2'];
    const result = await comeBack(url);
    networks.facebookPages = ['page-1', 'page-2'];
    expect(result).toMatchObject({ status: 'error', error: 'wrong_account' });
    expect(result.message).toMatch(/Page not found/);
    expect(await comeBack(url)).toEqual(result);
  });

  it('refuses the channel of another network or organization', async () => {
    expect((await authorize(one, { refresh: blogOne })).status).toBe(400);
    expect((await authorize(two, { refresh: page })).status).toBe(404);
  });

  // what our own organizations use, from the panel or with a link
  it('leaves the connection of the panel as it was', async () => {
    const { url } = (await call('GET', `${API}/social/facebook`)).body;
    const state = stateOf(url);
    const connected = await fetch('http://127.0.0.1:3000/integrations/social-connect/facebook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state, code: 'ok', timezone: '0' }),
    });
    expect(connected.status).toBe(201);
    const channel = await connected.json();
    expect(channel).toMatchObject({ inBetweenSteps: true, internalId: 'fb-user', organizationId: 'super' });
    expect(channel.pages.length).toBe(3);

    const other = await prisma.integration.findFirst({ where: { organizationId: 'super', id: { not: channel.id } } });
    expect(other).toBeNull();
    const choose = (id: string) =>
      call('POST', `/integrations/public/provider/${id}/connect`, { key: '', body: { state, page: 'page-2' } });
    expect((await choose(channel.id)).body).toEqual({ success: true });
    expect(await prisma.integration.findUnique({ where: { id: channel.id } })).toMatchObject({
      internalId: 'page-2',
      inBetweenSteps: false,
      organizationId: 'super',
    });
  });
});

// The same database behind a backend with Stripe, where the plan says how many
// channels an organization can have: one that has no plan has none
describe('the plan', () => {
  it('limits every way to connect, but not connecting again', async () => {
    const withPlans = async (path: string, body?: object) => {
      const response = await fetch(`http://127.0.0.1:3300${API}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: SUPER_KEY, 'X-Postiz-Org': client, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
    const client = await newOrganization('without-a-plan');
    // the key that calls needs one, the client that it acts as does not
    await prisma.subscription.create({
      data: { organizationId: 'super', subscriptionTier: 'ULTIMATE', period: 'YEARLY', totalChannels: 100 },
    });
    const authorization = { integration: 'facebook', redirectUrl: REDIRECT, state: STATE };
    const refused = { status: 402, body: { code: 'plan_limit' } };
    expect(await withPlans('/integrations/authorize', authorization)).toMatchObject(refused);
    expect(
      await withPlans('/integrations/connect-fields', {
        integration: 'wordpress',
        fields: { domain: 'https://blog-one.fake.test', username: 'editor', password: secrets.blogPassword },
      })
    ).toMatchObject(refused);
    expect(await prisma.integration.count({ where: { organizationId: client } })).toBe(0);

    const { id } = await insertChannel(client, 'facebook', 'token');
    expect((await withPlans('/integrations/authorize', { ...authorization, refresh: id })).status).toBe(200);
  });

  // MIGRATE_PROVIDERS=linkedin:threads in that backend
  it('of a network that is being replaced is for the panel', async () => {
    const client = await newOrganization('migrating');
    const { id } = await insertChannel(client, 'linkedin', 'token');
    const response = await fetch(`http://127.0.0.1:3300${API}/integrations/authorize`, {
      method: 'POST',
      headers: { Authorization: SUPER_KEY, 'X-Postiz-Org': client, 'Content-Type': 'application/json' },
      body: JSON.stringify({ integration: 'linkedin', redirectUrl: REDIRECT, state: STATE, refresh: id }),
    });
    expect([response.status, (await response.json()).code]).toEqual([409, 'network_replaced']);
    expect(await prisma.integration.findUniqueOrThrow({ where: { id } })).toMatchObject({ providerIdentifier: 'linkedin' });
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
      url: 'https://feeds.fake.test/feed.xml',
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
    expect((await call('DELETE', `${API}/autoposts/${autopost.id}`, { org: one })).body.deleted).toBe(true);
  });

  it('webhooks', async () => {
    const body = {
      name: 'Hook',
      url: 'https://hooks.fake.test/hook',
      integrations: [{ id: blogOne }],
    };
    const webhook = (await call('POST', `${API}/webhooks`, { org: one, body })).body;
    expect(webhook).toMatchObject({ name: 'Hook', integrations: [{ id: blogOne }] });
    expect((await call('PUT', `${API}/webhooks/${webhook.id}`, { org: one, body: { ...body, integrations: [] } })).body.integrations).toEqual([]);
    expect(
      (await call('POST', `${API}/webhooks`, { org: one, body: { ...body, integrations: [{ id: blogTwo }] } })).status
    ).toBe(404);
    expect((await call('POST', `${API}/webhooks/${webhook.id}/test`, { org: one })).body).toEqual({
      delivered: true,
      status: 200,
    });
    expect(networks.to('hooks.fake.test', 'POST', '/hook')).toHaveLength(1);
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
  let post: string;

  it('tells Creatia, signed, and insists with the same event until it answers', async () => {
    let failures = 2;
    const stop = networks.on(({ host }) =>
      host === 'creatia.fake.test' && failures-- > 0 ? { status: 503 } : undefined
    );
    const tag = (await call('POST', `${API}/tags`, { org: one, body: { name: 'News', color: '#00f' } })).body;
    post = await create(
      one,
      blogPost(blogOne, 'Published', { tags: [{ value: 'News', label: 'News' }] })
    );
    const attempts = await until('three deliveries', () => {
      const all = networks.deliveries.filter(({ body }) => body.postId === post);
      return all.length >= 3 && all;
    });
    stop();

    const seen = new Set<string>();
    for (const { headers, raw, body, at } of attempts) {
      const timestamp = String(headers['x-postiz-timestamp']);
      expect(headers['x-postiz-signature']).toBe(
        `sha256=${createHmac('sha256', process.env.CREATIA_EVENTS_SECRET!)
          .update(`${timestamp}.${raw}`)
          .digest('hex')}`
      );
      // of this attempt, not of the first one
      expect(Math.abs(at / 1000 - Number(timestamp))).toBeLessThan(5);
      expect(headers['x-postiz-event']).toBe('post.published');
      expect(headers['x-postiz-event-id']).toBe(body.id);
      seen.add(raw);
    }
    expect(seen.size).toBe(1);

    const [{ body }] = attempts;
    const current = await getPost(post, one);
    expect(body).toEqual({
      id: expect.any(String),
      version: expect.any(Number),
      type: 'post.published',
      occurredAt: expect.any(String),
      orgId: one,
      externalId: 'client-1',
      integrationId: blogOne,
      integration: 'wordpress',
      postId: post,
      group: current.group,
      state: 'PUBLISHED',
      error: null,
      errorCode: null,
      releaseURL: expect.stringMatching(/^https:\/\/blog-one\.fake\.test\/post-/),
      publishDate: expect.any(String),
    });
    expect(published('blog-one.fake.test', 'Published')).toHaveLength(1);

    expect(current).toMatchObject({
      state: 'PUBLISHED',
      error: null,
      releaseURL: body.releaseURL,
      integration: { id: blogOne, identifier: 'wordpress', name: 'My blog' },
      tags: [{ id: tag.id, name: 'News' }],
      settings: { title: 'Published', type: 'posts' },
    });
    expect(current.thread).toHaveLength(1);
    expect((await call('GET', `${API}/posts/${post}/release-url`, { org: one })).body.releaseURL).toBe(current.releaseURL);
  });

  it('tells why a post was rejected', async () => {
    const stop = networks.on(({ host, method }) =>
      host === 'blog-one.fake.test' && method === 'POST'
        ? { status: 403, body: { code: 'rest_cannot_create' } }
        : undefined
    );
    const id = await create(one, blogPost(blogOne, 'Rejected'));
    const { body } = await until('post.failed', () => eventOf('post.failed', 'postId', id));
    stop();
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

  it('never publishes a post again without being told to', async () => {
    const path = `${API}/posts/${post}/date`;
    const refused = await call('PUT', path, { org: one, body: { date: inSeconds(1) } });
    expect(refused).toMatchObject({ status: 409, body: { code: 'republish_required' } });
    expect((await call('PUT', path, { org: one, body: { date: 'tomorrow' } })).status).toBe(400);
  });

  it('moves a scheduled post to another date', async () => {
    const id = await create(
      one,
      blogPost(blogOne, 'Moved', { type: 'schedule', date: inSeconds(3600) })
    );
    expect((await getPost(id, one)).state).toBe('QUEUE');
    const moved = await call('PUT', `${API}/posts/${id}/date`, {
      org: one,
      body: { date: inSeconds(5) },
    });
    expect(moved.body).toMatchObject({ id, state: 'QUEUE' });
    await inState(id, 'PUBLISHED', one);
    expect(published('blog-one.fake.test', 'Moved')).toHaveLength(1);
  });

  // the same answer that creating it gives, and nothing left behind
  it('validates like it creates, without creating', async () => {
    const good = blogPost(blogOne, 'Valid', { type: 'schedule', date: inSeconds(86400) });
    const [item] = good.posts;
    const media = (path: string, id = 'm') => ({
      ...good,
      posts: [{ ...item, value: [{ content: 'x', image: [{ id, path }] }] }],
    });
    const foreign = (
      await call('POST', `${API}/upload-by-reference`, { org: two, body: { url: 'https://media.fake.test/theirs.png' } })
    ).body.id;
    const theirs = await create(two, blogPost(blogTwo, 'Theirs', { type: 'draft' }));
    const bodies: [string, object, boolean][] = [
      ['valid', good, true],
      ['with media', media('https://media.fake.test/a.png'), true],
      ['title too short', { ...good, posts: [{ ...item, settings: { title: 'x', type: 'posts' } }] }, false],
      ['nothing to say', { ...good, posts: [{ ...item, value: [{ content: '', image: [] }] }] }, false],
      ['value is not a list', { ...good, posts: [{ ...item, value: 'text' }] }, false],
      ['no posts', { ...good, posts: [] }, false],
      ['a media that is not a file', media('https://media.fake.test/a.exe'), false],
      ['no date', { ...good, date: undefined }, false],
      ['posts are not a list', { ...good, posts: { 0: item } }, false],
      ['the media of somebody else', media('https://media.fake.test/a.png', foreign), false],
      ['a post of somebody else', { ...good, posts: [{ ...item, value: [{ ...item.value[0], id: theirs }] }] }, false],
      ['the channel of somebody else', { ...good, posts: [{ ...item, integration: { id: blogTwo } }] }, false],
    ];

    const state = async () => [
      await prisma.post.count(),
      await prisma.tagsPosts.count(),
      await prisma.platformPublication.count(),
    ];
    const before = await state();
    const validated: Record<string, boolean> = {};
    for (const [name, body] of bodies) {
      const { status, body: answer } = await call('POST', `${API}/posts/validate`, { org: one, body });
      validated[name] = status === 200 && answer.valid;
      expect([name, status < 500]).toEqual([name, true]);
    }
    expect(await state()).toEqual(before);

    const created: Record<string, boolean> = {};
    for (const [name, body] of bodies) {
      const { status, body: answer } = await call('POST', `${API}/posts`, { org: one, body });
      created[name] = status === 201;
      if (status === 201) {
        await call('DELETE', `${API}/posts/${answer[0].postId}`, { org: one });
      }
    }
    expect(validated).toEqual(created);
    expect(validated).toEqual(Object.fromEntries(bodies.map(([name, , expected]) => [name, expected])));
  });

  it('keeps comments', async () => {
    const path = `${API}/posts/${post}/comments`;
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

  // it takes two minutes of waiting: it runs from the beginning, with a client of
  // its own
  it('gives every change once a post is read, without skipping one', () => changes);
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
    const total = async (query: string) =>
      (await call('GET', `${API}/organizations?externalId=client-2${query}`)).body.total;
    expect([await total(''), await total('&includeDeleted=true')]).toEqual([0, 1]);
    // a link that was given before
    expect(await comeBack(link)).toMatchObject({ status: 'error', state: STATE });
    expect(await prisma.integration.count({ where: { organizationId: two, deletedAt: null } })).toBe(0);

    const back = await call('POST', `${API}/organizations`, {
      body: { name: 'Client two again', externalId: 'client-2' },
    });
    expect(back.body).toMatchObject({ id: two, created: false, name: 'Client two again', deletedAt: null });
  });
});

describe('the events', () => {
  it('never carried a token', () => {
    expect(networks.deliveries.length).toBeGreaterThan(3);
    for (const { raw } of networks.deliveries) {
      assertNoSecrets('an event', raw);
    }
  });
});
