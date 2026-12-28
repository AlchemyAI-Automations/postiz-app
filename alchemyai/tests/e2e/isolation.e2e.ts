// One client never reaches another one: not with its ids, and not through what
// both share on a network. And an application with OAuth reaches none of this.
import { AuthService } from '@gitroom/helpers/auth/auth.service';
import {
  allowToPublish,
  API,
  authorize,
  BACKEND,
  blogPost,
  call,
  comeBack,
  confirm,
  connectBlog,
  create,
  inSeconds,
  insertChannel,
  inState,
  networks,
  newOrganization,
  prisma,
  setUp,
  STATE,
  tearDown,
  until,
  withPicture,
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
    const hook = (path: string) => ({ name: 'Hook', url: `https://hooks.fake.test/${path}`, integrations: [] as object[] });
    await call('POST', `${API}/webhooks`, { org: one, body: hook('isolation') });
    // a row from before the channels were checked
    await prisma.webhooks.create({
      data: { ...hook('crossed'), organizationId: one, integrations: { create: { integrationId: blogTwo } } },
    });
    // a site that answers with the id of the draft of the other client
    networks.on(({ host, method }) =>
      host === 'blog-one.fake.test' && method === 'POST'
        ? { status: 201, body: { id: draft, link: 'https://blog-one.fake.test/x' } }
        : undefined
    );
    const id = await create(one, blogPost(blogOne, 'Mine'));
    await inState(id, 'PUBLISHED', one);
    const [sent] = await until('the webhook', () => {
      const requests = networks.to('hooks.fake.test', 'POST', '/isolation');
      return requests.length && requests;
    });
    expect(sent.raw).not.toContain('A secret draft');
    expect(JSON.parse(sent.raw).map((post: any) => post.id)).toEqual([id]);
    expect(networks.to('hooks.fake.test', 'POST', '/crossed')).toEqual([]);
  });

  it('a post never publishes the media of somebody else', async () => {
    const foreign = (await call('POST', `${API}/upload-by-reference`, { org: two, body: { url: 'https://media.fake.test/foreign.png' } })).body.id;
    allowToPublish('isolation');
    const { id: page } = await insertChannel(one, 'facebook', 'isolation-fb-token', { internalId: 'isolation-page' });
    const id = await create(one, withPicture(page, 'facebook', 'borrowed', { type: 'schedule', date: inSeconds(6) }));
    // saved before anybody checked: what goes out is the file that it says
    await prisma.post.update({ where: { id }, data: { image: JSON.stringify([{ id: foreign, path: 'https://media.fake.test/shown.png' }]) } });
    await inState(id, 'PUBLISHED', one);
    expect(networks.published('borrowed').map(({ media }) => media)).toEqual([['https://media.fake.test/shown.png']]);
  });

  it('the same LinkedIn login keeps its own tokens in each one', async () => {
    const connect = async (org: string) =>
      (await comeBack((await authorize(org, { integration: 'linkedin' })).body.url, undefined, 'linkedin')).integrationId;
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
    expect(await tokens(first)).toEqual(before);

    // connecting again without a new refresh token does not lose the old one,
    // in the channel nor in another one of the same login
    const sibling = await insertChannel(one, 'linkedin', 'old', {
      internalId: 'li-company',
      rootInternalId: 'li-person',
      refreshToken: 'refresh-of-the-sibling',
    });
    networks.on(({ path }) =>
      path === '/oauth/v2/accessToken'
        ? { body: { access_token: 'renewed', expires_in: 5184000, scope: 'openid,profile,w_member_social' } }
        : undefined
    );
    expect(await connect(one)).toBe(first);
    expect(await tokens(first)).toMatchObject({ token: 'renewed', refreshToken: before.refreshToken });
    expect(await tokens(sibling.id)).toMatchObject({ token: 'renewed', refreshToken: 'refresh-of-the-sibling' });
    expect((await tokens(second)).token).not.toBe('renewed');
  });

  it('a short link only counts for who made it', async () => {
    networks.shortLinks = { own: { tenantId: one, clicks: 3 }, foreign: { tenantId: two, clicks: 99 } };
    const id = await create(one, blogPost(blogOne, 'https://dub.fake.test/own and https://dub.fake.test/foreign end', { type: 'draft' }));
    expect((await call('GET', `${API}/posts/${id}/statistics`, { org: one })).body.clicks).toEqual([
      { short: 'https://dub.fake.test/own', original: 'https://example.com/', clicks: 3 },
    ]);
  });

  it('Facebook and Instagram with one login are two channels, and none takes the place of another network', async () => {
    const [facebook, instagram] = await Promise.all(['facebook', 'instagram'].map((integration) => authorize(one, { integration })));
    const first = await comeBack(facebook.body.url);
    const second = await comeBack(instagram.body.url, undefined, 'instagram');
    expect(second.integrationId).not.toBe(first.integrationId);
    await confirm(one, first.integrationId);
    await confirm(one, second.integrationId);
    const choose = (id: string, optionId: string) =>
      call('POST', `${API}/integrations/${id}/options`, { org: one, body: { optionId } });
    expect((await choose(first.integrationId, 'ig-of-page-1')).status).toBe(404);
    expect((await choose(second.integrationId, 'ig-of-page-1')).body).toMatchObject({ identifier: 'instagram', internalId: 'ig-of-page-1' });

    const taken = await insertChannel(one, 'x', 'token', { internalId: 'page-2' });
    expect(await choose(first.integrationId, 'page-2')).toMatchObject({ status: 409, body: { code: 'already_connected' } });
    expect(await prisma.integration.findUniqueOrThrow({ where: { id: taken.id } })).toMatchObject({ providerIdentifier: 'x', token: 'token', deletedAt: null });
    expect((await choose(first.integrationId, 'page-1')).body).toMatchObject({ identifier: 'facebook', internalId: 'page-1' });
    await prisma.integration.delete({ where: { id: taken.id } });
  });
});

describe('every route with an id', () => {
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
  let plugBody: { func: string; fields: unknown[] };

  const fixtures = async (org: string, blog: string) => {
    const { id: x } = await insertChannel(org, 'x', 'token:secret', {
      internalId: `x-of-${org}`,
      additionalSettings: JSON.stringify([{ title: 'Verified', description: 'd', type: 'checkbox', value: false }]),
    });
    const { available } = (await call('GET', `${API}/integrations/${x}/plugs`, { org })).body;
    plugBody = {
      func: available[0].methodName,
      fields: available[0].fields.map((f: any) => ({ name: f.name, value: f.type === 'number' ? '100' : 'Some longer text' })),
    };
    const post = await create(org, blogPost(blog, 'Fixture', { type: 'draft' }));
    const { integrationId: pending } = await comeBack((await authorize(org)).body.url);
    await confirm(org, pending);
    return {
      blog,
      x,
      post,
      pending,
      plug: await make(org, `/integrations/${x}/plugs`, plugBody),
      group: (await call('PUT', `${API}/integrations/${blog}/group`, { org, body: { name: 'Group' } })).body.customer.id as string,
      tag: await make(org, '/tags', { name: 'T', color: 'c' }),
      set: await make(org, '/sets', { name: 'S', content: 'c' }),
      signature: await make(org, '/signatures', { content: 'S', autoAdd: false }),
      autopost: await make(org, '/autoposts', feed),
      webhook: await make(org, '/webhooks', hook),
      comment: await make(org, `/posts/${post}/comments`, { content: 'c', displayName: 'n' }),
      media: await make(org, '/upload-by-reference', { url: `https://media.fake.test/of-${org}.png` }),
      thread: (await call('GET', `${API}/posts/${post}`, { org })).body.group as string,
    };
  };
  type Ids = Awaited<ReturnType<typeof fixtures>>;

  // the ones that delete go last, the owner calls them in this order
  const routesOf = (a: Ids): Record<string, [string, unknown?]> => ({
    'GET /integrations/{id}': [`/integrations/${a.blog}`],
    'POST /integrations/{id}/confirm': [`/integrations/${a.pending}/confirm`, { state: STATE }],
    'GET /integrations/{id}/options': [`/integrations/${a.pending}/options`],
    'POST /integrations/{id}/options': [`/integrations/${a.pending}/options`, { optionId: 'page-2' }],
    'PUT /integrations/{id}/name': [`/integrations/${a.blog}/name`, { name: 'x' }],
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
  });

  // the ones that upstream had: each one refuses in its own way
  const upstreamOf = (a: Ids): Record<string, [string, unknown?]> => ({
    'GET /find-slot/{id}': [`/find-slot/${a.blog}`],
    'GET /integration-settings/{id}': [`/integration-settings/${a.blog}`],
    'POST /integration-trigger/{id}': [`/integration-trigger/${a.blog}`, { methodName: 'x', data: {} }],
    'DELETE /integrations/{id}': [`/integrations/${a.blog}`],
    'GET /analytics/{integration}': [`/analytics/${a.blog}?date=7`],
    'GET /analytics/post/{postId}': [`/analytics/post/${a.post}?date=7`],
    'GET /media/{id}/status': [`/media/${a.media}/status`],
    'GET /debug/posts/{id}': [`/debug/posts/${a.post}`],
    'GET /posts/{id}/missing': [`/posts/${a.post}/missing`],
    'PUT /posts/{id}/settings': [`/posts/${a.post}/settings`, { settings: { title: 'changed' } }],
    'PUT /posts/{id}/attachments': [`/posts/${a.post}/attachments`, { attachments: [] }],
    'PUT /posts/{id}/status': [`/posts/${a.post}/status`, { status: 'schedule' }],
    'PUT /posts/{id}/release-id': [`/posts/${a.post}/release-id`, { releaseId: '1' }],
    'DELETE /posts/{id}': [`/posts/${a.post}`],
    'DELETE /posts/group/{group}': [`/posts/group/${a.thread}`],
  });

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
      await prisma.media.findMany(own),
    ]);
  };

  it('refuses the id of another client, and an application, and changes nothing', async () => {
    const a = await fixtures(one, blogOne);
    const b = await fixtures(two, blogTwo);
    const routes = routesOf(a);
    const upstream = upstreamOf(a);

    // a route that is added without its case here fails this test
    const { paths } = await (await fetch(`${BACKEND}/docs-json`)).json();
    const documented = Object.entries(paths as Record<string, object>)
      .filter(([path]) => path.startsWith(API) && !path.startsWith(`${API}/organizations`) && path.includes('{'))
      .flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method.toUpperCase()} ${path.slice(API.length)}`))
      // the name of a network, and what a client does not have
      .filter((route) => !['GET /social/{integration}', 'GET /clipping/{id}'].includes(route));
    expect(documented.sort()).toEqual([...Object.keys(routes), ...Object.keys(upstream)].sort());

    // an application that the person approved for the organization
    const token = `pos_${'a'.repeat(40)}`;
    await prisma.oAuthAuthorization.create({
      data: {
        accessToken: AuthService.fixedEncryption(token),
        organization: { connect: { id: one } },
        user: { connect: { email_providerName: { email: 'super@fake.test', providerName: 'LOCAL' } } },
        oauthApp: { create: { name: 'App', redirectUrl: 'https://app.fake.test', clientId: 'app' } },
      },
    });
    expect((await call('GET', `${API}/integrations`, { key: token })).status).toBe(200);

    const before = [await rowsOf(one), await rowsOf(two)];
    const run = async (caller: { org?: string; key?: string }) => {
      const statuses: Record<string, number> = {};
      for (const [route, [path, body]] of Object.entries(routes)) {
        statuses[route] = (await call(route.split(' ')[0], API + path, { ...caller, body })).status;
      }
      return statuses;
    };
    const all = (status: number) => Object.fromEntries(Object.keys(routes).map((name) => [name, status]));
    expect(await run({ org: two })).toEqual(all(404));
    expect(await run({ key: token })).toEqual(all(403));
    for (const [route, [path, body]] of Object.entries(upstream)) {
      const { body: answer } = await call(route.split(' ')[0], API + path, { org: two, body });
      expect([route, JSON.stringify(answer)]).toEqual([route, expect.not.stringMatching(new RegExp(`blog-one|Fixture|of-${one}`))]);
    }
    // the ones without an id, for an application
    for (const [method, path] of [
      ['GET', '/networks'], ['GET', '/plugs'], ['POST', '/integrations/authorize'], ['POST', '/integrations/connect-fields'],
      ['GET', '/tags'], ['POST', '/webhooks'], ['POST', '/autoposts/test-feed'], ['PUT', '/settings/shortlink'],
      ['GET', '/posts/list'], ['POST', '/posts/validate'], ['GET', '/organizations'], ['GET', '/platform/posts/changes'],
    ]) {
      const body = method === 'GET' ? undefined : {};
      expect([path, (await call(method, API + path, { key: token, body })).status]).toEqual([path, 403]);
    }

    // an own parent with something of the other client inside
    const nested: [string, string, unknown, number][] = [
      ['PUT', `/integrations/${b.x}/plugs/${a.plug}/active`, { active: false }, 404],
      ['POST', `/posts/${b.post}/comments`, { content: 'x', displayName: 'x', parentId: a.comment }, 400],
      ['POST', `/posts/${b.post}/comments`, { content: 'x', displayName: 'x', postId: a.post }, 400],
      ['PUT', `/webhooks/${b.webhook}`, { ...hook, integrations: [{ id: a.blog }] }, 404],
      ['PUT', `/autoposts/${b.autopost}`, { ...feed, integrations: [{ id: b.blog }, { id: a.blog }] }, 404],
      ['POST', '/posts', blogPost(a.blog, 'x'), 400],
      ['POST', '/posts/validate', blogPost(a.blog, 'x'), 400],
      ['POST', '/integrations/connect-fields', {
        integration: 'wordpress', refresh: a.blog,
        fields: { domain: 'https://blog-one.fake.test', username: 'editor', password: secrets.blogPassword },
      }, 404],
    ];
    for (const [method, path, body, status] of nested) {
      expect([method, path, (await call(method, API + path, { org: two, body })).status]).toEqual([method, path, status]);
    }
    expect([await rowsOf(one), await rowsOf(two)]).toEqual(before);

    // and all of them work for who owns the ids
    const owner = await run({ org: one });
    expect(Object.entries(owner).filter(([, status]) => ![200, 201].includes(status))).toEqual([]);
  });
});
