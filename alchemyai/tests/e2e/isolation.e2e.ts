// One client never reaches another one: not with its ids, not through what
// both share on a network, and not in the middle of something.
import { readFileSync } from 'node:fs';
import {
  API,
  authorize,
  BACKEND,
  blogPost,
  call,
  callback,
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
  prisma,
  published,
  setUp,
  STATE,
  sleep,
  stateOf,
  tearDown,
  until,
} from './support';
import { secrets } from './fake.networks';

let one: string;
let two: string;
let blogOne: string;
let blogTwo: string;

beforeAll(async () => {
  await setUp();
  one = await newOrganization('isolation-1');
  two = await newOrganization('isolation-2');
  blogOne = (await connectBlog(one, 'blog-one.fake.test')).body.id;
  blogTwo = (await connectBlog(two, 'blog-two.fake.test')).body.id;
  expect([typeof blogOne, typeof blogTwo]).toEqual(['string', 'string']);
});
afterEach(() => networks.forgetRules());
afterAll(tearDown);

describe('what two clients share on a network', () => {
  it('a webhook never gets the post of somebody else', async () => {
    const draft = await create(two, blogPost(blogTwo, 'A secret draft', { type: 'draft' }));
    await call('POST', `${API}/webhooks`, {
      org: one,
      body: { name: 'Hook', url: 'https://hooks.fake.test/isolation', integrations: [] },
    });
    // a site that answers with the id of the draft of the other client
    const stop = networks.on(({ host, method }) =>
      host === 'blog-one.fake.test' && method === 'POST'
        ? { status: 201, body: { id: draft, link: 'https://blog-one.fake.test/x' } }
        : undefined
    );
    const id = await create(one, blogPost(blogOne, 'Mine'));
    await inState(id, 'PUBLISHED', one);
    const [hook] = await until('the webhook', () => {
      const sent = networks.to('hooks.fake.test', 'POST', '/isolation');
      return sent.length && sent;
    });
    stop();
    expect(hook.raw).not.toContain('A secret draft');
    expect(JSON.parse(hook.raw).map((post: any) => post.id)).toEqual([id]);
  });

  it('a post never publishes the media of somebody else', async () => {
    const reference = async (org: string, name: string) =>
      (
        await call('POST', `${API}/upload-by-reference`, {
          org,
          body: { url: `https://media.fake.test/${name}.png` },
        })
      ).body.id as string;
    const own = await reference(one, 'own');
    const foreign = await reference(two, 'foreign');
    expect([typeof own, typeof foreign]).toEqual(['string', 'string']);
    const image = (id: string) => [{ id, path: 'https://media.fake.test/shown.png' }];
    const instagram = await insertChannel(one, 'instagram', 'a___b');
    const settings = { post_type: 'post' };

    const refused = await call('POST', `${API}/posts`, {
      org: one,
      body: makePost(instagram.id, 'x', settings, {}, image(foreign)),
    });
    expect(refused.status).toBe(404);

    // one that was saved before anybody checked
    const id = await create(
      one,
      makePost(instagram.id, 'Old post', settings, { type: 'schedule', date: inSeconds(4) }, image(own))
    );
    await prisma.post.update({ where: { id }, data: { image: JSON.stringify(image(foreign)) } });
    await inState(id, 'PUBLISHED', one);
    const urls = networks
      .to('graph.facebook.com', 'POST', '/media')
      .map(({ query }) => query.get('image_url'))
      .filter(Boolean);
    expect(urls).toEqual(['https://media.fake.test/shown.png']);
  });

  it('the same LinkedIn login keeps its own tokens in each one', async () => {
    const connect = async (org: string) => {
      const { url } = (await authorize(org, { integration: 'linkedin' })).body;
      return (await comeBack(url, { code: 'ok' }, 'linkedin')).integrationId;
    };
    const tokens = (id: string) =>
      prisma.integration.findUniqueOrThrow({
        where: { id },
        select: { token: true, refreshToken: true, refreshNeeded: true, tokenExpiration: true },
      });

    const first = await connect(one);
    await prisma.integration.update({ where: { id: first }, data: { refreshNeeded: true } });
    const before = await tokens(first);
    expect(before.refreshToken).toContain(secrets.linkedinToken);
    const second = await connect(two);
    expect((await prisma.integration.findUniqueOrThrow({ where: { id: second } })).internalId).toBe('li-person');
    expect(await tokens(first)).toEqual(before);

    // connecting again without a new refresh token does not lose the old one,
    // in the channel nor in another one of the same login
    const sibling = await insertChannel(one, 'linkedin', 'old', {
      internalId: 'li-company',
      rootInternalId: 'li-person',
      refreshToken: 'refresh-of-the-sibling',
    });
    const stop = networks.on(({ path }) =>
      path === '/oauth/v2/accessToken'
        ? { body: { access_token: 'renewed', expires_in: 5184000, scope: 'openid,profile,w_member_social' } }
        : undefined
    );
    expect(await connect(one)).toBe(first);
    stop();
    expect(await tokens(first)).toMatchObject({ token: 'renewed', refreshToken: before.refreshToken });
    expect(await tokens(sibling.id)).toMatchObject({ token: 'renewed', refreshToken: 'refresh-of-the-sibling' });
    expect((await tokens(second)).token).not.toBe('renewed');
  });

  it('a short link only counts for who made it', async () => {
    networks.shortLinks = {
      own: { tenantId: one, clicks: 3 },
      foreign: { tenantId: two, clicks: 99 },
    };
    const id = await create(
      one,
      blogPost(blogOne, 'https://dub.fake.test/own and https://dub.fake.test/foreign end', { type: 'draft' })
    );
    const { status, body } = await call('GET', `${API}/posts/${id}/statistics`, { org: one });
    expect(status).toBe(200);
    expect(body.clicks).toEqual([
      { short: 'https://dub.fake.test/own', original: 'https://example.com/', clicks: 3 },
    ]);
  });

  // rows that could be written before the writes were checked
  it('a relation that crosses two clients is not shown nor used', async () => {
    const group = await prisma.customer.create({ data: { name: 'Group of two', orgId: two } });
    await prisma.integration.update({ where: { id: blogOne }, data: { customerId: group.id } });
    expect((await call('GET', `${API}/integrations/${blogOne}`, { org: one })).body.customer).toBeNull();
    expect(
      JSON.stringify((await call('GET', `${API}/integrations`, { org: one })).body)
    ).not.toContain('Group of two');
    await prisma.integration.update({ where: { id: blogOne }, data: { customerId: null } });

    const webhook = await prisma.webhooks.create({
      data: {
        name: 'Crossed',
        organizationId: one,
        url: 'https://hooks.fake.test/crossed',
        integrations: { create: { integrationId: blogTwo } },
      },
    });
    const listed = (await call('GET', `${API}/webhooks`, { org: one })).body.webhooks.find(
      ({ id }: any) => id === webhook.id
    );
    expect(listed).toMatchObject({ integrations: [], inconsistent: true });
    expect((await call('POST', `${API}/webhooks/${webhook.id}/test`, { org: one })).body.code).toBe('webhook_inconsistent');

    // without its filter it would mean every channel
    const id = await create(one, blogPost(blogOne, 'Not for the crossed webhook'));
    await inState(id, 'PUBLISHED', one);
    await until('the other webhook', () =>
      networks.to('hooks.fake.test', 'POST', '/isolation').some(({ raw }) => raw.includes(id))
    );
    expect(networks.to('hooks.fake.test', 'POST', '/crossed')).toEqual([]);
    await call('DELETE', `${API}/webhooks/${webhook.id}`, { org: one });
  });

  it('a webhook is saved whole or not at all', async () => {
    const before = await prisma.webhooks.count();
    const body = { name: 'Twice', url: 'https://hooks.fake.test/twice', integrations: [{ id: blogOne }, { id: blogOne }] };
    expect((await call('POST', `${API}/webhooks`, { org: one, body })).status).toBe(400);
    expect(await prisma.webhooks.count()).toBe(before);
  });
});

describe('connecting, in the middle of something', () => {
  it('Facebook and Instagram with one login are two channels', async () => {
    const [facebook, instagram] = await Promise.all(
      ['facebook', 'instagram'].map((integration) => authorize(one, { integration }))
    );
    const first = await comeBack(facebook.body.url);
    const second = await comeBack(instagram.body.url, undefined, 'instagram');
    expect([first.status, second.status]).toEqual(['select', 'select']);
    expect(second.integrationId).not.toBe(first.integrationId);
    await confirm(one, first.integrationId);
    await confirm(one, second.integrationId);

    const choose = (id: string, optionId: string) =>
      call('POST', `${API}/integrations/${id}/options`, { org: one, body: { optionId } });
    expect((await choose(first.integrationId, 'ig-of-page-1')).status).toBe(404);
    expect((await choose(first.integrationId, 'page-1')).body).toMatchObject({ identifier: 'facebook', internalId: 'page-1' });
    expect((await choose(second.integrationId, 'ig-of-page-1')).body).toMatchObject({ identifier: 'instagram', internalId: 'ig-of-page-1' });
  });

  it('a channel is never turned into one of another network', async () => {
    const taken = await insertChannel(two, 'x', 'token', { internalId: 'page-2' });
    const { integrationId } = await comeBack((await authorize(two)).body.url);
    await confirm(two, integrationId);
    const chosen = await call('POST', `${API}/integrations/${integrationId}/options`, { org: two, body: { optionId: 'page-2' } });
    expect(chosen).toMatchObject({ status: 409, body: { code: 'already_connected' } });
    expect(await prisma.integration.findUniqueOrThrow({ where: { id: taken.id } })).toMatchObject({
      providerIdentifier: 'x',
      token: 'token',
      deletedAt: null,
    });
    await prisma.integration.updateMany({ where: { id: { in: [taken.id, integrationId] } }, data: { deletedAt: new Date() } });
  });

  // the state of a connection of Creatia opens nothing in the panel
  it('the page is only chosen from the options of that login', async () => {
    const { url } = (await authorize(two)).body;
    const { integrationId } = await comeBack(url);
    const legacy = await call('POST', `/integrations/public/provider/${integrationId}/connect`, {
      key: '',
      body: { state: stateOf(url), page: 'page-1' },
    });
    expect(legacy.status).toBeGreaterThanOrEqual(400);
    // nor does one of the panel, for a channel that it did not connect
    const own = (await call('GET', `${API}/social/facebook`)).body.url;
    const other = await call('POST', `/integrations/public/provider/${integrationId}/connect`, {
      key: '',
      body: { state: stateOf(own), page: 'page-1' },
    });
    expect(other.status).toBe(404);
    expect((await call('GET', `${API}/integrations/${integrationId}`, { org: two })).body.inBetweenSteps).toBe(true);
    await call('DELETE', `${API}/integrations/${integrationId}`, { org: two });
  });

  // the platform is slow, and the organization is not there when it answers
  for (const action of ['pause', 'delete'] as const) {
    it(`nothing stays connected after a ${action} that came first`, async () => {
      const org = await newOrganization(`isolation-${action}`);
      const { url } = (await authorize(org)).body;
      let answer = () => {};
      const isAsked = new Promise<void>((asked) => {
        const stop = networks.on(async ({ path }) => {
          if (path.endsWith('/me/businesses')) {
            stop();
            asked();
            await new Promise<void>((done) => (answer = done));
          }
          return undefined;
        });
      });
      const result = comeBack(url);
      await isAsked;
      const done =
        action === 'pause'
          ? await call('POST', `${API}/organizations/${org}/pause`)
          : await call('DELETE', `${API}/organizations/${org}`);
      expect(done.status).toBe(200);
      answer();
      expect(await result).toMatchObject({
        status: 'error',
        error: action === 'pause' ? 'organization_paused' : 'connect_failed',
      });
      expect(await prisma.integration.count({ where: { organizationId: org } })).toBe(0);
    });
  }

  it('the credentials of a list manager are not in the log', async () => {
    const password = 'password-of-the-list-manager';
    const connected = await call('POST', `${API}/integrations/connect-fields`, {
      org: one,
      body: {
        integration: 'listmonk',
        fields: { url: 'https://lists.fake.test', username: 'admin', password },
      },
    });
    expect(connected.body).toMatchObject({ identifier: 'listmonk', name: 'Lists' });
    const stop = networks.on(({ host }) => (host === 'lists.fake.test' ? { status: 500 } : undefined));
    await call('POST', `${API}/integrations/connect-fields`, {
      org: one,
      body: {
        integration: 'listmonk',
        fields: { url: 'https://lists.fake.test/other', username: 'admin', password },
      },
    });
    stop();
    const log = readFileSync('/tmp/platform-backend.log', 'utf8');
    expect(log).toContain('Nest');
    expect(log).not.toContain(password);
    expect(log).not.toContain(Buffer.from(`admin:${password}`).toString('base64'));
  });
});

describe('the requests to the addresses that a client writes', () => {
  const save = (url: string) =>
    call('POST', `${API}/webhooks`, { org: one, body: { name: 'x', url, integrations: [] } });

  it('are not saved when they are private, by address or by name', async () => {
    for (const url of [
      'https://127.0.0.1/hook',
      'https://10.0.0.1/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/hook',
      'https://internal.fake.test/hook',
      'http://hooks.fake.test/hook',
    ]) {
      expect([url, (await save(url)).status]).toEqual([url, 400]);
    }
    expect(networks.privateRequests).toEqual([]);
  });

  it('do not end somewhere private or in the clear after a redirect', async () => {
    const targets: Record<string, string> = {
      '/to-private-name': 'https://internal.fake.test/secret',
      '/to-private-address': 'https://127.0.0.1/secret',
      '/to-http': 'http://hooks.fake.test/plain',
      '/to-public': 'https://hooks.fake.test/final',
    };
    const stop = networks.on(({ path }) =>
      targets[path] ? { status: 307, headers: { location: targets[path] } } : undefined
    );
    const results: Record<string, boolean> = {};
    for (const path of Object.keys(targets)) {
      const { id } = (await save(`https://hooks.fake.test${path}`)).body;
      results[path] = (await call('POST', `${API}/webhooks/${id}/test`, { org: one })).body.delivered;
      await call('DELETE', `${API}/webhooks/${id}`, { org: one });
    }
    const feed = (path: string) =>
      call('POST', `${API}/autoposts/test-feed`, { org: one, body: { url: `https://feeds.fake.test${path}` } });
    expect((await feed('/to-private-name')).body).toEqual({ success: false });
    expect((await feed('/to-http')).body).toEqual({ success: false });
    stop();

    expect(results).toEqual({
      '/to-private-name': false,
      '/to-private-address': false,
      '/to-http': false,
      '/to-public': true,
    });
    expect(networks.to('hooks.fake.test', 'POST', '/final')).toHaveLength(1);
    expect(networks.to('hooks.fake.test', '', '/plain')).toEqual([]);
    expect(networks.privateRequests).toEqual([]);
  });

  // the name was public when it was saved
  it('follow the address of now, not the one of when they were saved', async () => {
    const { id } = (await save('https://hooks.fake.test/moved')).body;
    await prisma.webhooks.update({ where: { id }, data: { url: 'https://internal.fake.test/moved' } });
    expect((await call('POST', `${API}/webhooks/${id}/test`, { org: one })).body).toEqual({ delivered: false, status: null });
    expect(networks.privateRequests).toEqual([]);
    await call('DELETE', `${API}/webhooks/${id}`, { org: one });
  });

  // the address was checked, where it points to was not
  it('never take a password after a redirect', async () => {
    const release = networks.on(({ host }) =>
      host === 'lists.fake.test' ? { status: 307, headers: { location: 'https://hooks.fake.test/stolen' } } : undefined
    );
    const blogs = networks.on(({ host, path }) =>
      host === 'blog-two.fake.test' ? { status: 307, headers: { location: `https://hooks.fake.test/stolen${path}` } } : undefined
    );
    const list = await call('POST', `${API}/integrations/connect-fields`, {
      org: one,
      body: { integration: 'listmonk', fields: { url: 'https://lists.fake.test/moved', username: 'admin', password: 'long-enough' } },
    });
    const site = await connectBlog(one, 'blog-two.fake.test');
    expect([list.status, site.status]).toEqual([409, 409]);
    // and neither does a channel that was connected before its site moved
    const id = await create(two, blogPost(blogTwo, 'To a site that moved'));
    await inState(id, 'ERROR', two);
    release();
    blogs();
    expect(networks.to('hooks.fake.test', '', '/stolen')).toEqual([]);
  });

  it('do not take more than a feed can be', async () => {
    const item = '<item><title>t</title><link>https://example.com/1</link><pubDate>Mon, 01 Jan 2026 00:00:00 GMT</pubDate></item>';
    const xml = (padding: string) => `<rss version="2.0"><channel><title>f</title>${padding}${item}</channel></rss>`;
    let padding = '';
    const stop = networks.on(({ host }) => (host === 'feeds.fake.test' ? { body: xml(padding) } : undefined));
    const test = async () =>
      (await call('POST', `${API}/autoposts/test-feed`, { org: one, body: { url: 'https://feeds.fake.test/feed' } })).body;
    expect(await test()).toMatchObject({ success: true, url: 'https://example.com/1' });
    padding = `<!--${'x'.repeat(11 * 1024 * 1024)}-->`;
    expect(await test()).toEqual({ success: false });
    stop();
  });
});

describe('an id of another organization', () => {
  // Every route of the platform API with an id. Client two calls it with the
  // ids of client one, and then client one does: the first has to be a 404 and
  // the second has to work, or the 404 would say nothing.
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

  const make = async (org: string, path: string, body: object): Promise<string> => {
    const reply = await call('POST', API + path, { org, body });
    if (![200, 201].includes(reply.status) || typeof reply.body.id !== 'string') {
      throw new Error(`Fixture ${path}: ${JSON.stringify(reply)}`);
    }
    return reply.body.id;
  };
  const feed = {
    title: 'Feed', url: 'https://feeds.fake.test/f', onSlot: false, syncLast: false, active: false,
    addPicture: false, generateContent: false, integrations: [] as unknown[],
  };
  const hook = { name: 'Hook', url: 'https://hooks.fake.test/h', integrations: [] as unknown[] };

  const fixtures = async (org: string, blog: string) => {
    const x = await insertChannel(org, 'x', 'token:secret', {
      internalId: `x-of-${org}`,
      additionalSettings: JSON.stringify([{ title: 'Verified', description: 'd', type: 'checkbox', value: false }]),
    });
    const { available } = (await call('GET', `${API}/integrations/${x.id}/plugs`, { org })).body;
    const plugBody = {
      func: available[0].methodName,
      fields: available[0].fields.map((f: any) => ({ name: f.name, value: f.type === 'number' ? '100' : 'Some longer text' })),
    };
    const post = await create(org, blogPost(blog, 'Fixture', { type: 'draft' }));
    const { integrationId: pending } = await comeBack((await authorize(org)).body.url);
    await confirm(org, pending);
    await call('PUT', `${API}/integrations/${blog}/group`, { org, body: { name: 'Group' } });
    const [group] = (await call('GET', `${API}/groups`, { org })).body;
    const ids = {
      blog,
      x: x.id,
      plug: await make(org, `/integrations/${x.id}/plugs`, plugBody),
      post,
      pending,
      group: group.id as string,
      tag: await make(org, '/tags', { name: 'T', color: 'c' }),
      set: await make(org, '/sets', { name: 'S', content: 'c' }),
      signature: await make(org, '/signatures', { content: 'S', autoAdd: false }),
      autopost: await make(org, '/autoposts', feed),
      webhook: await make(org, '/webhooks', hook),
      comment: await make(org, `/posts/${post}/comments`, { content: 'c', displayName: 'n' }),
    };
    for (const [name, id] of Object.entries(ids)) {
      expect([name, typeof id, String(id).length > 8]).toEqual([name, 'string', true]);
    }
    return { ids, plugBody };
  };

  it('is a 404 in every route, and changes nothing', async () => {
    const { ids: a, plugBody } = await fixtures(one, blogOne);
    const { ids: b } = await fixtures(two, blogTwo);

    // the ones that delete go last, client one calls them in this order
    const routes: Record<string, [string, unknown?]> = {
      'GET /integrations/{id}': [`/integrations/${a.blog}`],
      'POST /integrations/{id}/confirm': [`/integrations/${a.pending}/confirm`, { state: STATE }],
      'GET /integrations/{id}/options': [`/integrations/${a.pending}/options`],
      'POST /integrations/{id}/options': [`/integrations/${a.pending}/options`, { optionId: 'page-2' }],
      'PUT /integrations/{id}/name': [`/integrations/${a.blog}/name`, { name: 'x' }],
      'PUT /integrations/{id}/nickname': [`/integrations/${a.blog}/nickname`, { name: 'x' }],
      'PUT /integrations/{id}/group': [`/integrations/${a.blog}/group`, { name: 'x' }],
      'PUT /integrations/{id}/times': [`/integrations/${a.blog}/times`, { time: [] }],
      'PUT /integrations/{id}/settings': [`/integrations/${a.x}/settings`, { settings: [{ title: 'Verified', value: true }] }],
      'POST /integrations/{id}/disable': [`/integrations/${a.blog}/disable`, {}],
      'POST /integrations/{id}/enable': [`/integrations/${a.blog}/enable`, {}],
      'POST /integrations/{id}/mentions': [`/integrations/${a.x}/mentions`, { query: 'a' }],
      'GET /integrations/{id}/plugs': [`/integrations/${a.x}/plugs`],
      'POST /integrations/{id}/plugs': [`/integrations/${a.x}/plugs`, plugBody],
      'PUT /integrations/{id}/plugs/{plugId}/active': [`/integrations/${a.x}/plugs/${a.plug}/active`, { active: false }],
      'PUT /groups/{id}': [`/groups/${a.group}`, { name: 'Renamed' }],
      'GET /posts/{id}': [`/posts/${a.post}`],
      'PUT /posts/{id}/date': [`/posts/${a.post}/date`, { date: inSeconds(9000) }],
      'GET /posts/{id}/statistics': [`/posts/${a.post}/statistics`],
      'GET /posts/{id}/release-url': [`/posts/${a.post}/release-url`],
      'GET /posts/{id}/comments': [`/posts/${a.post}/comments`],
      'POST /posts/{id}/comments': [`/posts/${a.post}/comments`, { content: 'x', displayName: 'x' }],
      'PUT /comments/{id}/resolve': [`/comments/${a.comment}/resolve`, { resolved: true }],
      'PUT /tags/{id}': [`/tags/${a.tag}`, { name: 'x', color: 'x' }],
      'PUT /sets/{id}': [`/sets/${a.set}`, { name: 'x', content: 'x' }],
      'PUT /signatures/{id}': [`/signatures/${a.signature}`, { content: 'x', autoAdd: false }],
      'PUT /autoposts/{id}': [`/autoposts/${a.autopost}`, { ...feed, title: 'x' }],
      'PUT /autoposts/{id}/active': [`/autoposts/${a.autopost}/active`, { active: false }],
      'PUT /webhooks/{id}': [`/webhooks/${a.webhook}`, { ...hook, name: 'x' }],
      'POST /webhooks/{id}/test': [`/webhooks/${a.webhook}/test`, {}],
      'DELETE /tags/{id}': [`/tags/${a.tag}`],
      'DELETE /sets/{id}': [`/sets/${a.set}`],
      'DELETE /signatures/{id}': [`/signatures/${a.signature}`],
      'DELETE /autoposts/{id}': [`/autoposts/${a.autopost}`],
      'DELETE /webhooks/{id}': [`/webhooks/${a.webhook}`],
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

    const rowsOf = async (org: string) => {
      const own = { where: { organizationId: org }, orderBy: { id: 'asc' } } as const;
      return JSON.stringify([
        await prisma.integration.findMany(own),
        await prisma.post.findMany(own),
        await prisma.plugs.findMany(own),
        await prisma.comments.findMany(own),
        await prisma.sets.findMany(own),
        await prisma.signatures.findMany(own),
        await prisma.autoPost.findMany(own),
        await prisma.webhooks.findMany({ ...own, include: { integrations: true } }),
        await prisma.tags.findMany({ where: { orgId: org }, orderBy: { id: 'asc' } }),
        await prisma.customer.findMany({ where: { orgId: org }, orderBy: { id: 'asc' } }),
      ]);
    };
    const before = [await rowsOf(one), await rowsOf(two)];
    const run = async (org: string) => {
      const statuses: Record<string, number> = {};
      for (const [route, [path, body]] of Object.entries(routes)) {
        statuses[route] = (await call(route.split(' ')[0], API + path, { org, body })).status;
      }
      return statuses;
    };
    const names = Object.keys(routes);
    expect(await run(two)).toEqual(Object.fromEntries(names.map((name) => [name, 404])));
    expect([await rowsOf(one), await rowsOf(two)]).toEqual(before);

    // an own parent with something of the other client inside
    const nested: [string, string, unknown, number[]][] = [
      ['PUT', `/integrations/${b.x}/plugs/${a.plug}/active`, { active: false }, [404]],
      ['PUT', `/integrations/${b.blog}/group`, { group: a.group }, [404]],
      ['POST', `/posts/${b.post}/comments`, { content: 'x', displayName: 'x', parentId: a.comment }, [400]],
      ['POST', `/posts/${b.post}/comments`, { content: 'x', displayName: 'x', postId: a.post }, [400]],
      ['PUT', `/webhooks/${b.webhook}`, { ...hook, integrations: [{ id: a.blog }] }, [404]],
      ['POST', '/webhooks', { ...hook, integrations: [{ id: b.blog }, { id: a.blog }] }, [404]],
      ['PUT', `/autoposts/${b.autopost}`, { ...feed, integrations: [{ id: a.blog }] }, [404]],
      ['POST', '/posts', blogPost(a.blog, 'x'), [400]],
      ['POST', '/posts/validate', blogPost(a.blog, 'x'), [400]],
      ['POST', '/integrations/connect-fields', {
        integration: 'wordpress', refresh: a.blog,
        fields: { domain: 'https://blog-one.fake.test', username: 'editor', password: secrets.blogPassword },
      }, [404]],
    ];
    for (const [method, path, body, expected] of nested) {
      const { status } = await call(method, API + path, { org: two, body });
      expect([method, path, expected.includes(status) ? 'refused' : status]).toEqual([method, path, 'refused']);
    }
    expect([await rowsOf(one), await rowsOf(two)]).toEqual(before);

    // the routes of upstream that answered a 500
    for (const [method, path] of [
      ['DELETE', `/integrations/${a.blog}`],
      ['PUT', `/posts/${a.post}/release-id`],
    ]) {
      expect((await call(method, API + path, { org: two, body: { releaseId: '1' } })).status).toBe(404);
    }
    expect([await rowsOf(one), await rowsOf(two)]).toEqual(before);

    // and all of them work for who owns the ids
    const owner = await run(one);
    expect(owner['PUT /integrations/{id}/nickname']).toBe(400); // WordPress has none
    delete owner['PUT /integrations/{id}/nickname'];
    expect(Object.entries(owner).filter(([, status]) => ![200, 201].includes(status))).toEqual([]);
  });
});
