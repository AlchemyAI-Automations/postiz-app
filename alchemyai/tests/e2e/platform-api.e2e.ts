// The platform API (alchemyai/PLATFORM_API.md) as Creatia uses it: over http,
// against the real backend. Only the networks are fake.
jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: () => ({}) },
}));

import { Redis } from 'ioredis';
import { IntegrationRepository } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.repository';
import {
  API,
  authorize,
  blogPost,
  call,
  comeBack,
  confirm,
  connectBlog,
  create,
  getPost,
  inSeconds,
  LIVE_KEY,
  makePost,
  networks,
  newOrganization,
  prisma,
  setUp,
  settingsOf,
  STATE,
  stateOf,
  sleep,
  tearDown,
  until,
  whileTemporalHangs,
} from './support';
import { secrets } from './fake.networks';

let one: string;
let two: string;
let blogOne: string;
let blogTwo: string;
const redis = new Redis(`${process.env.REDIS_URL}/3`);

const feed = {
  title: 'Feed', url: 'https://feeds.fake.test/feed.xml', onSlot: false, syncLast: false, active: false,
  addPicture: false, generateContent: false, content: 'New:', integrations: [] as unknown[],
};
const rss = (link: string) =>
  `<rss version="2.0"><channel><title>f</title><item><title>t</title><link>${link}</link><pubDate>Mon, 01 Jan 2026 00:00:00 GMT</pubDate></item></channel></rss>`;

beforeAll(async () => {
  await setUp();
  one = await newOrganization('client-1');
  two = await newOrganization('client-2');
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
      ['DELETE', '/organizations/super'],
    ]) {
      const body = method === 'GET' ? undefined : { name: 'x', externalId: 'x' };
      expect((await call(method, API + path, { key: '', body })).status).toBe(401);
      expect((await call(method, API + path, { key: LIVE_KEY, body })).status).toBe(403);
    }
    expect((await call('GET', `${API}/integrations`, { key: LIVE_KEY, org: one })).status).toBe(403);
  });

  it('are created once per externalId, even at the same time', async () => {
    const replies = await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        call('POST', `${API}/organizations`, { body: { name: ' Client three ', externalId: 'client-3' } })
      )
    );
    expect(replies.map(({ status }) => status)).toEqual(Array(5).fill(200));
    expect(new Set(replies.map(({ body }) => body.id)).size).toBe(1);
    expect(replies.filter(({ body }) => body.created)).toHaveLength(1);
    expect(replies[0].body).toMatchObject({ externalId: 'client-3', name: 'Client three', channels: 0 });
    expect(await prisma.organization.count({ where: { name: 'Client three' } })).toBe(1);

    for (const body of [{ name: '   ', externalId: 'a' }, { name: 'A' }, { name: 'A', externalId: 'with spaces' }]) {
      expect(await call('POST', `${API}/organizations`, { body })).toMatchObject({ status: 400, body: { msg: expect.any(String) } });
    }
  });

  it('are found, listed and renamed, and only the ones that Creatia created', async () => {
    const { organizations, total } = (await call('GET', `${API}/organizations`)).body;
    expect(organizations).toHaveLength(total);
    expect(organizations.map((o: any) => o.externalId)).toEqual(expect.arrayContaining(['client-1', 'client-2', 'client-3']));
    expect((await call('GET', `${API}/organizations?limit=1&page=1`)).body.organizations).toEqual([organizations[1]]);
    expect((await call('GET', `${API}/organizations?externalId=client-2`)).body.organizations.map((o: any) => o.id)).toEqual([two]);
    await call('PUT', `${API}/organizations/${one}`, { body: { name: 'Renamed' } });
    expect((await call('GET', `${API}/organizations/${one}`)).body.name).toBe('Renamed');

    for (const id of ['super', 'live', 'does-not-exist']) {
      for (const method of ['GET', 'PUT', 'DELETE']) {
        const body = method === 'PUT' ? { name: 'x' } : undefined;
        expect([id, method, (await call(method, `${API}/organizations/${id}`, { body })).status]).toEqual([id, method, 404]);
      }
    }
  });

  it('X-Postiz-Org acts as the client, also in uploads and media by reference', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const form = new FormData();
    form.append('file', new Blob([png], { type: 'image/png' }), 'picture.png');
    const upload = await call('POST', `${API}/upload`, { org: one, form });
    const reference = await call('POST', `${API}/upload-by-reference`, { org: one, body: { url: 'https://media.fake.test/original.png' } });
    const media = await prisma.media.findMany({ where: { id: { in: [upload.body.id, reference.body.id] } } });
    expect(media.map((m) => m.organizationId)).toEqual([one, one]);
    expect((await call('GET', `${API}/media`, { org: two })).body.results).toHaveLength(0);
    expect((await call('GET', `${API}/media`, { org: 'nope' })).status).toBe(404);
  });
});

it('the networks say how each one connects, without the ones that mix clients', async () => {
  const { networks: list } = (await call('GET', `${API}/networks`, { org: one })).body;
  const byId = Object.fromEntries(list.map((n: any) => [n.identifier, n]));
  expect(byId.facebook).toEqual({ identifier: 'facebook', name: 'Facebook Page', type: 'oauth', configured: true, needsSelection: true });
  expect(byId.x).toMatchObject({ type: 'oauth', configured: true, needsSelection: false });
  expect(byId.youtube).toMatchObject({ configured: false });
  expect(byId.wordpress.fields.map((f: any) => f.key)).toEqual(['domain', 'username', 'password']);
  // Telegram is on in this instance
  expect(byId.telegram).toBeUndefined();
  for (const integration of ['telegram', 'youtube', 'wordpress', 'nothing']) {
    expect(await authorize(one, { integration })).toMatchObject({ status: 400, body: { code: 'network_not_available' } });
  }
});

describe('connecting', () => {
  let page: string;
  const choose = (id: string, optionId: string, org = one) =>
    call('POST', `${API}/integrations/${id}/options`, { org, body: { optionId } });
  const channel = async (id: string, org = one) => (await call('GET', `${API}/integrations/${id}`, { org })).body;

  it('with fields checks them, and the credentials', async () => {
    expect((await connectBlog(one, 'blog-one.fake.test', { domain: 'no' })).status).toBe(400);
    // the password would travel in the clear
    expect((await connectBlog(one, 'blog-one.fake.test', { domain: 'http://blog-one.fake.test' })).body.code).toBe('https_required');
    expect(networks.to('blog-one.fake.test')).toEqual([]);
    const wrong = await connectBlog(one, 'blog-one.fake.test', { password: 'other' });
    expect(wrong).toMatchObject({ status: 409, body: { msg: expect.stringMatching(/WordPress rejected the login/) } });

    const connected = await connectBlog(one, 'blog-one.fake.test');
    expect(connected.body).toMatchObject({ identifier: 'wordpress', name: 'Blog blog-one.fake.test', disabled: false, confirmed: true, refreshNeeded: false });
    blogOne = connected.body.id;
    blogTwo = (await connectBlog(two, 'blog-two.fake.test')).body.id;
    expect((await connectBlog(one, 'blog-one.fake.test')).body.id).toBe(blogOne);
    expect((await call('GET', `${API}/organizations/${one}`)).body.channels).toBe(1);
  });

  it('only comes back to the allowed origins', async () => {
    for (const redirectUrl of [
      'https://evil.fake.test/callback',
      'http://creatia.fake.test/callback',
      'https://creatia.fake.test:8443/callback',
      'https://user:pass@creatia.fake.test/callback',
      'javascript:alert(1)',
    ]) {
      expect([redirectUrl, (await authorize(one, { redirectUrl })).body.code]).toEqual([redirectUrl, 'redirect_not_allowed']);
    }
  });

  it('is over when the person cancels, for good', async () => {
    const { url } = (await authorize(one)).body;
    const cancelled = { from: 'wizard', status: 'error', error: 'access_denied', integration: 'facebook', state: STATE };
    expect(await comeBack(url, { error: 'access_denied' })).toEqual(cancelled);
    expect(await comeBack(url)).toEqual(cancelled);
    expect(networks.to('graph.facebook.com')).toEqual([]);
  });

  it('has a state that nobody guesses, for one network and one hour', async () => {
    const { url } = (await authorize(one)).body;
    expect(stateOf(url).length).toBeGreaterThanOrEqual(40);
    expect(await comeBack(url, { code: 'ok' }, 'linkedin')).toMatchObject({ status: 'error', error: 'connect_failed' });
    expect(networks.to('www.linkedin.com')).toEqual([]);

    const late = (await authorize(one)).body.url;
    const key = `platformLink:${stateOf(late)}`;
    await redis.set(key, JSON.stringify({ ...JSON.parse((await redis.get(key))!), expiresAt: Date.now() - 1 }));
    expect(await comeBack(late)).toMatchObject({ status: 'error', error: 'link_expired', state: STATE });
  });

  it('happens once when the callback arrives several times', async () => {
    const { url } = (await authorize(one)).body;
    let answer = () => {};
    const release = networks.on(async ({ path }) => {
      if (path.endsWith('/me/permissions')) {
        await new Promise<void>((done) => (answer = done));
      }
      return undefined;
    });
    const first = comeBack(url);
    const permissions = () => networks.to('graph.facebook.com', 'GET', '/me/permissions').length;
    await until('the network', permissions);
    // the network takes its time, and nobody says that it failed
    expect(await comeBack(url)).toMatchObject({ status: 'processing', state: STATE });
    const third = comeBack(url);
    answer();
    release();
    const result = await first;
    expect(result.status).toBe('select');
    expect([await third, await comeBack(url)]).toEqual([result, result]);
    expect(permissions()).toBe(1);
    await call('DELETE', `${API}/integrations/${result.integrationId}`, { org: one });
  });

  it('a page waits until Creatia says who connected it, and never shows its token', async () => {
    const result = await comeBack((await authorize(one)).body.url);
    expect(result).toMatchObject({ status: 'select', integration: 'facebook', state: STATE });
    page = result.integrationId;
    expect(await channel(page)).toMatchObject({ inBetweenSteps: true, disabled: true, confirmed: false });

    const refused = { status: 409, body: { code: 'not_confirmed' } };
    expect(await call('GET', `${API}/integrations/${page}/options`, { org: one })).toMatchObject(refused);
    expect(await call('POST', `${API}/integrations/${page}/enable`, { org: one })).toMatchObject(refused);
    expect(await call('POST', `${API}/integrations/${page}/mentions`, { org: one, body: { query: 'a' } })).toMatchObject(refused);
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
    expect((await choose(page, 'page-of-somebody-else')).status).toBe(404);
    expect((await choose(page, 'page-without-permission')).body.code).toBe('option_not_granted');
    expect((await choose(page, 'page-1')).body).toMatchObject({ id: page, internalId: 'page-1', name: 'Page page-1', inBetweenSteps: false });
    expect((await prisma.integration.findUniqueOrThrow({ where: { id: page } })).token).toBe(secrets.facebookPageToken);
    expect((await choose(page, 'page-1')).body.code).toBe('selection_not_needed');
  });

  it('an expired login is not a person without pages', async () => {
    const { integrationId } = await comeBack((await authorize(two)).body.url);
    await confirm(two, integrationId);
    // a token that is renewed before the page is chosen takes the mark away
    await prisma.integration.update({ where: { id: integrationId }, data: { inBetweenSteps: false } });
    expect((await channel(integrationId, two)).inBetweenSteps).toBe(true);
    expect((await call('GET', `${API}/integrations/${integrationId}/options`, { org: two })).body.options).toHaveLength(3);
    networks.on(({ path }) =>
      path.endsWith('/me/accounts') ? { status: 400, body: { error: { message: 'Session has expired', code: 190 } } } : undefined
    );
    expect(await call('GET', `${API}/integrations/${integrationId}/options`, { org: two })).toMatchObject({
      status: 409,
      body: { code: 'channel_reconnect_needed' },
    });
    await call('DELETE', `${API}/integrations/${integrationId}`, { org: two });
  });

  it('a page that was already a channel keeps it, turned off if it was', async () => {
    await call('POST', `${API}/integrations/${page}/disable`, { org: one });
    const { integrationId } = await comeBack((await authorize(one)).body.url);
    await confirm(one, integrationId);
    // it takes no posts until it has its page, whatever the route
    const body = makePost(integrationId, 'Too early', settingsOf.facebook, { type: 'schedule', date: inSeconds(9000) });
    for (const route of ['/posts/validate', '/posts']) {
      expect([route, (await call('POST', API + route, { org: one, body })).status]).toEqual([route, 400]);
    }
    const draft = await prisma.post.create({
      data: { organizationId: one, integrationId, state: 'DRAFT', content: 'x', group: 'early', publishDate: new Date() },
    });
    expect((await call('PUT', `${API}/posts/${draft.id}/status`, { org: one, body: { status: 'schedule' } })).status).toBe(400);
    // if it has them, they are not the ones of the other channel
    const rows = () => Promise.all([
      prisma.integration.findMany({ where: { id: { in: [integrationId, page] } }, orderBy: { id: 'asc' } }),
      prisma.post.findMany({ where: { organizationId: one } }),
    ]);
    const before = await rows();
    expect(await choose(integrationId, 'page-1')).toMatchObject({ status: 409, body: { code: 'channel_has_posts' } });
    expect(await rows()).toEqual(before);
    expect((await call('DELETE', `${API}/posts/${draft.id}`, { org: one })).status).toBe(200);
    expect((await choose(integrationId, 'page-1')).body).toMatchObject({ id: page, disabled: true });
    expect((await call('GET', `${API}/integrations/${integrationId}`, { org: one })).status).toBe(404);
    await call('POST', `${API}/integrations/${page}/enable`, { org: one });
  });

  it('a channel that is turned off before it has its page stays off', async () => {
    const { integrationId } = await comeBack((await authorize(one)).body.url);
    await confirm(one, integrationId);
    await call('POST', `${API}/integrations/${integrationId}/disable`, { org: one });
    expect((await choose(integrationId, 'page-2')).body).toMatchObject({ id: integrationId, internalId: 'page-2', disabled: true });
    await call('DELETE', `${API}/integrations/${integrationId}`, { org: one });
  });

  it('a profile that the network does not give changes nothing', async () => {
    const { integrationId } = await comeBack((await authorize(one, { integration: 'instagram' })).body.url, undefined, 'instagram');
    await confirm(one, integrationId);
    const release = networks.on(({ path, query }) =>
      path.endsWith('/ig-of-page-1') && query.get('fields')?.startsWith('username')
        ? { status: 400, body: { error: { message: 'Please retry your request later', code: 2 } } }
        : undefined
    );
    expect(await choose(integrationId, 'ig-of-page-1')).toMatchObject({ status: 400, body: { code: 'network_error' } });
    // nor an account that comes without an id
    const nameless = networks.on(({ path }) =>
      path.endsWith('/me/accounts')
        ? { body: { data: [{ id: 'page-1', access_token: secrets.facebookPageToken, name: 'x', instagram_business_account: {} }] } }
        : undefined
    );
    const { options } = (await call('GET', `${API}/integrations/${integrationId}/options`, { org: one })).body;
    expect(options.map((option: any) => option.id)).not.toContain('undefined');
    expect((await choose(integrationId, 'undefined')).status).toBe(404);
    nameless();
    expect(await channel(integrationId)).toMatchObject({ inBetweenSteps: true, internalId: expect.stringMatching(/^pending:/) });
    release();
    expect((await choose(integrationId, 'ig-of-page-1')).body).toMatchObject({ internalId: 'ig-of-page-1', inBetweenSteps: false });
    await call('DELETE', `${API}/integrations/${integrationId}`, { org: one });
  });

  it('again only renews the credentials, and of the same account', async () => {
    await prisma.integration.update({ where: { id: page }, data: { refreshNeeded: true } });
    expect(await comeBack((await authorize(one, { refresh: page })).body.url)).toMatchObject({ status: 'connected', integrationId: page });
    expect(await channel(page)).toMatchObject({ refreshNeeded: false, inBetweenSteps: false, internalId: 'page-1', confirmed: true, disabled: false });

    networks.facebookPages = ['page-2'];
    const other = await comeBack((await authorize(one, { refresh: page })).body.url);
    networks.facebookPages = ['page-1', 'page-2'];
    expect(other).toMatchObject({ status: 'error', error: 'wrong_account', message: expect.stringMatching(/Page not found/) });
    expect((await authorize(one, { refresh: blogOne })).status).toBe(400);
    expect((await authorize(two, { refresh: page })).status).toBe(404);
  });

  // LinkedIn has no page to choose: it would be ready to publish
  it('an account that nobody confirms does nothing, and is discarded in a day', async () => {
    const connect = async () =>
      (await comeBack((await authorize(two, { integration: 'linkedin' })).body.url, undefined, 'linkedin')).integrationId;
    const id = await connect();
    expect((await channel(id, two)).disabled).toBe(true);
    // nothing uses its credentials: neither a post, nor its tools or analytics
    expect((await call('POST', `${API}/posts`, { org: two, body: blogPost(id, 'Not mine') })).status).toBe(400);
    expect((await call('POST', `${API}/integration-trigger/${id}`, { org: two, body: { methodName: 'x', data: {} } })).status).toBe(404);
    expect((await call('GET', `${API}/analytics/${id}?date=7`, { org: two })).status).not.toBe(200);
    // nor the renewal of every token, nor an autopost
    await prisma.integration.updateMany({ where: { id: { in: [id, blogTwo] } }, data: { tokenExpiration: new Date() } });
    const model = { model: prisma } as any;
    const repository = new IntegrationRepository(model, model, model, model, model, model, { decryptFields: async (row: any) => row } as any);
    const renewed = (await repository.needsToBeRefreshed()).map((integration) => integration.id);
    expect([renewed.includes(blogTwo), renewed.includes(id)]).toEqual([true, false]);
    networks.on(({ host }) => (host === 'feeds.fake.test' ? { body: rss('https://example.com/unconfirmed') } : undefined));
    const autopost = { ...feed, active: true };
    // the same for one that was confirmed and has no page yet
    const { integrationId: waiting } = await comeBack((await authorize(two)).body.url);
    await confirm(two, waiting);
    for (const unfinished of [id, waiting]) {
      expect((await call('POST', `${API}/autoposts`, { org: two, body: { ...autopost, integrations: [{ id: unfinished }] } })).status).toBe(404);
    }
    const everywhere = await call('POST', `${API}/autoposts`, { org: two, body: autopost });
    const drafts = () => prisma.post.findMany({ where: { organizationId: two, content: { contains: 'example.com/unconfirmed' } } });
    await until('the draft of the feed', async () => (await drafts()).length);
    await sleep(2000);
    expect((await drafts()).map((post) => post.integrationId)).toEqual([blogTwo]);
    await call('DELETE', `${API}/autoposts/${everywhere.body.id}`, { org: two });
    await call('DELETE', `${API}/integrations/${waiting}`, { org: two });

    await prisma.platformUnconfirmedChannel.update({ where: { integrationId: id }, data: { createdAt: new Date(Date.now() - 25 * 3600 * 1000) } });
    expect((await confirm(two, id)).body.code).toBe('state_mismatch');
    await authorize(one); // whoever connects next takes it away
    expect((await call('GET', `${API}/integrations/${id}`, { org: two })).status).toBe(404);
    expect(await prisma.integration.findUniqueOrThrow({ where: { id } })).toMatchObject({ token: '', refreshToken: '' });

    expect(await connect()).toBe(id);
    expect((await confirm(two, id)).body.disabled).toBe(false);
    expect(await connect()).toBe(id);
    expect(await channel(id, two)).toMatchObject({ confirmed: true, disabled: false });
    await call('DELETE', `${API}/integrations/${id}`, { org: two });
  });

  // what our own organizations use, from the panel or with a link
  it('leaves the connection of the panel as it was', async () => {
    const connect = (network: string, body: object) =>
      fetch(`http://127.0.0.1:3000/integrations/social-connect/${network}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timezone: '0', ...body }),
      });
    const { url } = (await call('GET', `${API}/social/facebook`)).body;
    const state = stateOf(url);
    const connected = await (await connect('facebook', { state, code: 'ok' })).json();
    expect(connected).toMatchObject({ inBetweenSteps: true, internalId: 'fb-user', organizationId: 'super' });
    expect(connected.pages).toHaveLength(3);
    const chosen = await call('POST', `/integrations/public/provider/${connected.id}/connect`, { key: '', body: { state, page: 'page-2' } });
    expect(chosen.body).toEqual({ success: true });
    expect(await prisma.integration.findUnique({ where: { id: connected.id } })).toMatchObject({ internalId: 'page-2', disabled: false });

    // somebody says no on X: nothing tries to sign in with it
    networks.on(({ path }) =>
      path === '/oauth/request_token'
        ? {
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: `oauth_token=${'t'.repeat(27)}&oauth_token_secret=s&oauth_callback_confirmed=true`,
          }
        : undefined
    );
    const x = stateOf((await call('GET', `${API}/social/x`)).body.url);
    const asked = networks.to('api.x.com').length;
    expect((await connect('x', { state: x, error: 'access_denied' })).status).toBe(400);
    expect(networks.to('api.x.com')).toHaveLength(asked);
    expect(await redis.get(`login:${x}`)).toBeTruthy();
  });
});

it('the settings of a channel', async () => {
  const put = (path: string, body: object, id = blogOne) => call('PUT', `${API}/integrations/${id}/${path}`, { org: one, body });
  expect((await put('name', { name: 'My blog' })).body).toMatchObject({ name: 'My blog', originalName: 'Blog blog-one.fake.test' });
  const { customer } = (await put('group', { name: 'North' })).body;
  expect(customer.name).toBe('North');
  expect((await call('PUT', `${API}/groups/${customer.id}`, { org: one, body: { name: 'South' } })).body).toEqual({ id: customer.id, name: 'South' });
  expect((await put('group', {})).body.customer).toBeNull();
  expect((await put('times', { time: [{ time: 600 }] })).body.time).toEqual([{ time: 600 }]);
  expect((await put('times', { time: 'x' })).status).toBe(400);

  const x = await prisma.integration.create({
    data: {
      organizationId: one, internalId: 'x-1', name: 'X', providerIdentifier: 'x', type: 'social', token: 'token:secret',
      additionalSettings: JSON.stringify([{ title: 'Verified', description: 'd', type: 'checkbox', value: false }]),
    },
  });
  expect((await put('settings', { settings: [{ title: 'Verified', value: true }] }, x.id)).body.additionalSettings).toEqual([
    { title: 'Verified', description: 'd', type: 'checkbox', value: true },
  ]);
  expect((await put('settings', { settings: [{ title: 'Other', value: 1 }] }, x.id)).status).toBe(400);

  const plugs = `${API}/integrations/${x.id}/plugs`;
  const { available, configured } = (await call('GET', plugs, { org: one })).body;
  expect(configured).toEqual([]);
  const func = available[0].methodName;
  const fields = available[0].fields.map((f: any) => ({ name: f.name, value: f.type === 'number' ? '100' : 'Some longer text' }));
  expect((await call('POST', plugs, { org: one, body: { func: 'token', fields } })).status).toBe(400);
  expect((await call('POST', plugs, { org: one, body: { func, fields: [] } })).status).toBe(400);
  const saved = await call('POST', plugs, { org: one, body: { func, fields } });
  expect(saved.body).toMatchObject({ func, activated: true, fields });
  expect((await call('PUT', `${plugs}/${saved.body.id}/active`, { org: one, body: { active: false } })).body.activated).toBe(false);
});

describe('what an organization keeps', () => {
  const hook = { name: 'Hook', url: 'https://hooks.fake.test/hook', integrations: [] };
  const kinds: [string, object, object][] = [
    ['tags', { name: 'Sale', color: '#f00' }, { name: 'Sales', color: '#0f0' }],
    ['sets', { name: 'A', content: '{}' }, { name: 'B', content: '{}' }],
    ['signatures', { content: 'first', autoAdd: true }, { content: 'second', autoAdd: false }],
    ['autoposts', feed, { ...feed, title: 'Feed 2' }],
    ['webhooks', hook, { ...hook, name: 'Hook 2' }],
  ];

  it.each(kinds)('%s are created, listed, changed and deleted', async (kind, first, second) => {
    const list = async (org = one) => (await call('GET', `${API}/${kind}`, { org })).body[kind];
    const before = (await list()).length;
    const { body } = await call('POST', `${API}/${kind}`, { org: one, body: first });
    expect(body).toMatchObject({ ...first, id: expect.any(String) });
    expect((await call('PUT', `${API}/${kind}/${body.id}`, { org: one, body: second })).body).toMatchObject({ ...second, id: body.id });
    expect(await list()).toHaveLength(before + 1);
    expect((await list(two)).some((row: any) => row.id === body.id)).toBe(false);
    expect((await call('POST', `${API}/${kind}`, { org: one, body: {} })).status).toBe(400);
    expect((await call('PUT', `${API}/${kind}/nobody`, { org: one, body: second })).status).toBe(404);
    expect((await call('DELETE', `${API}/${kind}/${body.id}`, { org: one })).body.deleted).toBe(true);
    expect(await list()).toHaveLength(before);
  });

  it('an autopost and a webhook take only own channels, and are tried', async () => {
    for (const [kind, body] of [['autoposts', feed], ['webhooks', hook]] as const) {
      const save = (integrations: unknown) => call('POST', `${API}/${kind}`, { org: one, body: { ...body, integrations } });
      const { body: saved } = await save([{ id: blogOne }, { id: blogOne }]);
      expect(saved.integrations).toEqual([{ id: blogOne }]);
      expect((await save([{ id: blogTwo }])).status).toBe(404);
      expect((await save('x')).status).toBe(400);
      if (kind === 'webhooks') {
        expect((await call('POST', `${API}/webhooks/${saved.id}/test`, { org: one })).body).toEqual({ delivered: true, status: 200 });
        expect(networks.to('hooks.fake.test', 'POST', '/hook')).toHaveLength(1);
        // the address is looked up when it is used, not only when it is saved
        await prisma.webhooks.update({ where: { id: saved.id }, data: { url: 'https://internal.fake.test/hook' } });
        expect((await call('POST', `${API}/webhooks/${saved.id}/test`, { org: one })).body.delivered).toBe(false);
        expect(networks.privateRequests).toEqual([]);
      } else {
        const activate = (active: boolean) => call('PUT', `${API}/autoposts/${saved.id}/active`, { org: one, body: { active } });
        expect([(await activate(true)).body.active, (await activate(true)).body.active, (await activate(false)).body.active]).toEqual([true, true, false]);
      }
      await call('DELETE', `${API}/${kind}/${saved.id}`, { org: one });
    }
    networks.on(({ host }) => (host === 'feeds.fake.test' ? { body: rss('https://example.com/1') } : undefined));
    expect((await call('POST', `${API}/autoposts/test-feed`, { org: one, body: { url: feed.url } })).body).toMatchObject({ success: true, url: 'https://example.com/1' });
  });

  it('an autopost that cannot start says it, and leaves nothing half made', async () => {
    const { body: saved } = await call('POST', `${API}/autoposts`, { org: one, body: feed });
    await whileTemporalHangs(async () => {
      const replies = await Promise.all([
        call('POST', `${API}/autoposts`, { org: one, body: { ...feed, title: 'Not started', active: true } }),
        call('PUT', `${API}/autoposts/${saved.id}/active`, { org: one, body: { active: true } }),
      ]);
      expect(replies.map(({ status }) => status)).toEqual([503, 503]);
    });
    const titles = (await call('GET', `${API}/autoposts`, { org: one })).body.autoposts.map((autopost: any) => autopost.title);
    expect(titles).toEqual(['Feed']);
    expect((await call('PUT', `${API}/autoposts/${saved.id}`, { org: one, body: { ...feed, active: true } })).body.active).toBe(true);
    await call('DELETE', `${API}/autoposts/${saved.id}`, { org: one });
  });

  it('the short link preference', async () => {
    const path = `${API}/settings/shortlink`;
    expect((await call('PUT', path, { org: one, body: { shortlink: 'NO' } })).body).toEqual({ shortlink: 'NO' });
    expect((await call('PUT', path, { org: one, body: { shortlink: 'x' } })).status).toBe(400);
    expect((await call('GET', path, { org: one })).body).toEqual({ shortlink: 'NO' });
    expect((await call('GET', path, { org: two })).body).toEqual({ shortlink: 'ASK' });
  });
});

describe('posts', () => {
  // the same answer that creating it gives, and nothing left behind
  it('are validated like they are created, without creating them', async () => {
    const good = blogPost(blogOne, 'Valid', { type: 'schedule', date: inSeconds(86400) });
    const [item] = good.posts;
    const media = (path: string, id = 'm') => ({ ...good, posts: [{ ...item, value: [{ content: 'x', image: [{ id, path }] }] }] });
    const foreign = (await call('POST', `${API}/upload-by-reference`, { org: two, body: { url: 'https://media.fake.test/theirs.png' } })).body.id;
    const theirs = await create(two, blogPost(blogTwo, 'Theirs', { type: 'draft' }));
    const bodies: [string, object, boolean][] = [
      ['valid', good, true],
      ['with media', media('https://media.fake.test/a.png'), true],
      ['title too short', { ...good, posts: [{ ...item, settings: { title: 'x', type: 'posts' } }] }, false],
      ['nothing to say', { ...good, posts: [{ ...item, value: [{ content: '', image: [] }] }] }, false],
      ['no posts', { ...good, posts: [] }, false],
      ['posts are not a list', { ...good, posts: { 0: item } }, false],
      ['a media that is not a file', media('https://media.fake.test/a.exe'), false],
      ['no date', { ...good, date: undefined }, false],
      ['the media of somebody else', media('https://media.fake.test/a.png', foreign), false],
      ['a cover of somebody else', { ...good, posts: [{ ...item, settings: { ...item.settings, main_image: { id: foreign, path: 'https://media.fake.test/theirs.png' } } }] }, false],
      ['a post of somebody else', { ...good, posts: [{ ...item, value: [{ ...item.value[0], id: theirs }] }] }, false],
      ['the channel of somebody else', { ...good, posts: [{ ...item, integration: { id: blogTwo } }] }, false],
    ];
    const count = await prisma.post.count();
    for (const [name, body, expected] of bodies) {
      const validated = await call('POST', `${API}/posts/validate`, { org: one, body });
      expect([name, validated.status < 500, validated.status === 200 && validated.body.valid]).toEqual([name, true, expected]);
    }
    expect(await prisma.post.count()).toBe(count);
    for (const [name, body, expected] of bodies) {
      const created = await call('POST', `${API}/posts`, { org: one, body });
      expect([name, created.status === 201]).toEqual([name, expected]);
      if (expected) {
        await call('DELETE', `${API}/posts/${created.body[0].postId}`, { org: one });
      }
    }
  });

  it('are listed with their tags and their thread, and take comments', async () => {
    await call('POST', `${API}/tags`, { org: one, body: { name: 'News', color: '#00f' } });
    const id = await create(one, blogPost(blogOne, 'Listed', { type: 'draft', tags: [{ value: 'News', label: 'News' }] }));
    expect(await getPost(id, one)).toMatchObject({
      state: 'DRAFT',
      error: null,
      errorCode: null,
      integration: { id: blogOne, identifier: 'wordpress', name: 'My blog' },
      tags: [{ name: 'News' }],
      settings: { title: 'Listed', type: 'posts' },
      thread: [{ id, content: '<p>Listed</p>', image: [] }],
    });
    const list = async (query: string) => (await call('GET', `${API}/posts/list?${query}`, { org: one })).body.posts?.map((p: any) => p.id);
    expect(await list(`state=DRAFT,ERROR&integration=${blogOne}`)).toEqual([id]);
    expect(await list('state=PUBLISHED')).toEqual([]);
    expect(await list(`endDate=${inSeconds(-3600)}`)).toEqual([]);
    expect(await list('state=NOPE')).toBeUndefined();
    expect((await call('GET', `${API}/find-slot`, { org: one })).body.date).toMatch(/T\d\d:\d\d:00$/);

    const path = `${API}/posts/${id}/comments`;
    expect((await call('POST', path, { org: one, body: { content: 'Hi' } })).status).toBe(400);
    const comment = await call('POST', path, { org: one, body: { content: 'Change it', displayName: 'Ana' } });
    expect(comment.body).toMatchObject({ content: 'Change it', name: 'Ana' });
    expect((await call('PUT', `${API}/comments/${comment.body.id}/resolve`, { org: one, body: { resolved: true } })).body.resolvedAt).not.toBeNull();
    expect((await call('GET', path, { org: one })).body.comments).toHaveLength(1);
  });
});

it('an organization is deleted without channels, and it can come back', async () => {
  const path = `${API}/organizations/${two}`;
  expect(await call('DELETE', path)).toMatchObject({ status: 409, body: { code: 'organization_has_channels' } });
  for (const { id } of (await call('GET', `${API}/integrations`, { org: two })).body) {
    expect((await call('DELETE', `${API}/integrations/${id}`, { org: two })).status).toBe(200);
  }

  // the network is slow, and the organization is not there when it answers
  const { url } = (await authorize(two)).body;
  let answer = () => {};
  const isAsked = new Promise<void>((asked) =>
    networks.on(async ({ path }) => {
      if (path.endsWith('/me/businesses')) {
        asked();
        await new Promise<void>((done) => (answer = done));
      }
      return undefined;
    })
  );
  const result = comeBack(url);
  await isAsked;
  expect((await call('DELETE', path)).body).toEqual({ id: two, deleted: true });
  answer();
  expect(await result).toMatchObject({ status: 'error', error: 'connect_failed', state: STATE });
  expect(await prisma.integration.count({ where: { organizationId: two, deletedAt: null } })).toBe(0);
  expect((await call('GET', path)).status).toBe(404);
  expect((await call('GET', `${API}/integrations`, { org: two })).status).toBe(404);
  expect((await call('GET', `${API}/organizations?externalId=client-2`)).body.total).toBe(0);

  const back = await call('POST', `${API}/organizations`, { body: { name: 'Again', externalId: 'client-2' } });
  expect(back.body).toMatchObject({ id: two, created: false, name: 'Again', deletedAt: null });
});
