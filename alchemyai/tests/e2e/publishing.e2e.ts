// How the posts go out: the ones of the live organization and the ones of the
// clients of Creatia, with the same engine. And what Creatia does with it: hear
// about the changes, move a post and pause a client.
import { Client } from 'pg';
import {
  accountOn,
  allowToPublish,
  API,
  call,
  create,
  four,
  getPost,
  inSeconds,
  insertChannel,
  inState,
  makePost,
  Network,
  networks,
  newOrganization,
  prisma,
  publicationOn,
  setUp,
  settingsOf,
  sleep,
  tearDown,
  until,
  whileTemporalHangs,
  withPicture,
} from './support';

const LIVE = 'live';
let client: string;
const channels = {} as Record<Network, string>;
const later = (seconds: number) => ({ type: 'schedule', date: inSeconds(seconds) });
const put = (org: string, id: string, what: string, body: object) =>
  call('PUT', `${API}/posts/${id}/${what}`, { org, body });
const newPosts = () => prisma.post.count();

beforeAll(async () => {
  await setUp();
  client = await newOrganization('publishing');
  // the database is called platform, and so are the accounts of its seed
  allowToPublish('platform');
  allowToPublish('client');
  const tokens = {
    facebook: 'client-fb-token',
    instagram: 'client-ig-token___client-ig-user',
    linkedin: 'client-li-token',
    x: 'client-x-token:secret',
  };
  for (const network of four) {
    const internalId = accountOn(network, 'client');
    channels[network] = (await insertChannel(client, network, tokens[network], { internalId })).id;
  }
});
afterEach(() => networks.forgetRules());
afterAll(tearDown);

it('a post of the live organization and one of a client go out once on each network', async () => {
  const start = inSeconds(0);
  await call('POST', `${API}/webhooks`, {
    org: client,
    body: { name: 'Hook', url: 'https://hooks.fake.test/client', integrations: [] },
  });
  const publish = async (org: string, owner: string) => {
    const ids: string[] = [];
    for (const network of four) {
      const channel = org === LIVE ? network : channels[network];
      ids.push(await create(org, withPicture(channel, network, `${owner} post`, later(8))));
    }
    for (const id of ids) {
      expect((await inState(id, 'PUBLISHED', org)).releaseURL).toMatch(/^https:/);
    }
    return ids;
  };
  const [live, ours] = await Promise.all([publish(LIVE, 'platform'), publish(client, 'client')]);

  // whatever could go out a second time has the time to do it
  await sleep(25_000);
  for (const owner of ['platform', 'client']) {
    expect(networks.published(`${owner} post`)).toEqual(
      four.map((network) => publicationOn(network, owner, `${owner} post`))
    );
  }

  // each webhook gets the posts of its organization, and of its channels
  const hooked = (path: string) =>
    networks
      .to('hooks.fake.test', 'POST')
      .filter((request) => request.path === path)
      .flatMap(({ raw }) => JSON.parse(raw).map((post: any) => post.id))
      .sort();
  expect(hooked('/platform')).toEqual([...live].sort());
  expect(hooked('/platform/page')).toEqual([live[0]]);
  expect(hooked('/client')).toEqual([...ours].sort());

  // and Creatia hears about the ones of its clients
  const { posts, hasMore } = (await call('GET', `${API}/platform/posts/changes?since=${start}`)).body;
  expect(hasMore).toBe(false);
  expect(posts.map((post: any) => post.id).sort()).toEqual([...ours].sort()); // none of the live one
  expect(posts[0]).toMatchObject({
    organizationId: client,
    externalId: 'publishing',
    state: 'PUBLISHED',
    releaseURL: expect.stringMatching(/^https:/),
    error: null,
    deleted: false,
  });
});

it('a thread whose comment is tried again still tells its webhook', async () => {
  let cuts = 0;
  networks.on(({ path }) => (path.endsWith('/comments') && !cuts++ ? { isCut: true } : undefined));
  const thread = makePost(channels.facebook, 'with a thread', settingsOf.facebook);
  thread.posts[0].value.push({ content: '<p>its comment</p>', image: [] });
  const before = networks.to('hooks.fake.test', 'POST', '/client').length;
  const id = await create(client, thread);
  const { raw } = await until('the webhook', () => networks.to('hooks.fake.test', 'POST', '/client')[before]);
  expect(networks.published('its comment')).toHaveLength(1);
  expect(networks.published('with a thread')).toHaveLength(1);
  expect(JSON.parse(raw)).toEqual([expect.objectContaining({ id, releaseURL: expect.stringMatching(/^https:/) })]);
});

it('what is a draft, or was deleted, never goes out', async () => {
  const draft = await create(client, withPicture(channels.facebook, 'facebook', 'unwanted draft', { type: 'draft' }));
  const deleted = await create(client, withPicture(channels.facebook, 'facebook', 'unwanted post', later(12)));
  await sleep(2500); // Temporal takes a moment to list a workflow
  expect((await call('DELETE', `${API}/posts/${deleted}`, { org: client })).status).toBe(200);
  await sleep(15_000);
  expect(networks.published('unwanted')).toEqual([]);
  expect((await getPost(draft, client)).state).toBe('DRAFT');
});

it('a rejection says why, and an attachment that is lost is never left out in silence', async () => {
  networks.on(({ path, raw }) =>
    path.endsWith('/feed') && raw.includes('rejected')
      ? { status: 400, body: { error: { message: '(#200) Requires pages_manage_posts, access token EAAB0123456789012345678901', code: 200 } } }
      : undefined
  );
  const rejected = await create(client, makePost(channels.facebook, 'rejected', settingsOf.facebook));
  expect(await inState(rejected, 'ERROR', client)).toMatchObject({ errorCode: expect.stringMatching(/rejected|unknown/), releaseURL: null });
  const stored = await prisma.errors.findMany({ where: { postId: rejected } });
  expect(stored.length).toBeGreaterThan(0);
  expect(JSON.stringify([stored, await prisma.post.findUnique({ where: { id: rejected } })])).not.toContain('EAAB0');

  // a media that is not there, and the one of somebody else, without a path
  const { id: foreign } = await prisma.media.create({ data: { name: 'f', path: 'https://media.fake.test/foreign.png', organizationId: LIVE } });
  for (const id of ['missing', foreign]) {
    const image = JSON.stringify([{ id }]);
    const post = await create(client, withPicture(channels.facebook, 'facebook', 'lost picture', later(10)));
    await prisma.post.update({ where: { id: post }, data: { image } });
    await inState(post, 'ERROR', client);
    expect((await prisma.post.findUniqueOrThrow({ where: { id: post } })).image).toBe(image);
  }
  expect(networks.published('lost picture')).toEqual([]);
});

describe('a new date', () => {
  it('moves a scheduled post, that goes out once and keeps repeating', async () => {
    const id = await create(client, withPicture(channels.facebook, 'facebook', 'moved', { ...later(3600), inter: 7 }));
    // editing it does not take the repetition away
    expect((await put(client, id, 'settings', { settings: { url: '' } })).status).toBe(200);
    expect((await put(client, id, 'attachments', { attachments: [] })).status).toBe(200);
    expect((await put(client, id, 'date', { date: inSeconds(1800) })).body).toMatchObject({ id, state: 'QUEUE' });
    expect((await put(client, id, 'date', { date: inSeconds(5) })).body.state).toBe('QUEUE');
    expect(await inState(id, 'PUBLISHED', client)).toMatchObject({ intervalInDays: 7 });

    // it already went out
    expect(await put(client, id, 'date', { date: inSeconds(5) })).toMatchObject({ status: 409, body: { code: 'republish_required' } });
    expect((await put(client, id, 'date', { date: 'tomorrow', republish: true })).status).toBe(400);
    await sleep(5000);
    expect(networks.published('moved')).toHaveLength(1);
    expect((await put(client, id, 'date', { date: inSeconds(3), republish: true })).status).toBe(200);
    await until('the second time', () => networks.published('moved').length === 2);
    await inState(id, 'PUBLISHED', client);
  });

  it('is one at a time, and only when Temporal confirms it', async () => {
    const date = inSeconds(150);
    const held = await create(client, makePost(channels.facebook, 'held up', settingsOf.facebook, { type: 'schedule', date }));
    const away = await create(client, makePost(channels.facebook, 'taken away', settingsOf.facebook, later(150)));
    expect((await put(client, away, 'date', { date: inSeconds(7200) })).status).toBe(200);
    await whileTemporalHangs(async () => {
      const first = put(client, held, 'date', { date: inSeconds(7200) });
      await sleep(1500);
      expect(await put(client, held, 'date', { date: inSeconds(1) })).toMatchObject({ status: 409, body: { code: 'post_changed' } });
      expect((await first).status).toBe(503);
    });

    // it goes out at the date of before, by the workflow of before
    const { publishDate } = await getPost(held, client);
    expect(new Date(publishDate).getTime()).toBe(new Date(date).getTime());
    await inState(held, 'PUBLISHED', client, 200);
    await sleep(5000);
    expect(networks.published('held up')).toHaveLength(1);
    expect(networks.published('taken away')).toEqual([]);
  });

  it('is refused when the post is going out, or went out meanwhile', async () => {
    const soon = await create(client, makePost(channels.facebook, 'soon', settingsOf.facebook, later(100)));
    const refused = { status: 409, body: { code: 'post_changed' } };
    expect(await put(client, soon, 'date', { date: inSeconds(3600) })).toMatchObject(refused);
    expect(await put(client, soon, 'date', { date: inSeconds(3600), republish: true })).toMatchObject(refused);

    // the worker writes its result between the reading and the writing
    const raced = await create(client, makePost(channels.facebook, 'raced', settingsOf.facebook, later(3600)));
    const worker = new Client({ connectionString: process.env.DATABASE_URL });
    await worker.connect();
    await worker.query('begin');
    await worker.query(`update "Post" set state = 'PUBLISHED', "releaseURL" = 'https://live' where id = $1`, [raced]);
    const answer = put(client, raced, 'date', { date: inSeconds(5) });
    await sleep(2000);
    await worker.query('commit');
    await worker.end();
    expect(await answer).toMatchObject(refused);
    expect(await getPost(raced, client)).toMatchObject({ state: 'PUBLISHED', releaseURL: 'https://live' });
    await call('DELETE', `${API}/posts/${soon}`, { org: client });
    await sleep(8000);
    expect(networks.published('raced')).toEqual([]);
  });
});

it('a body that would publish something else is refused before anything is written', async () => {
  const good = withPicture(channels.facebook, 'facebook', 'refused', later(3600));
  const before = await newPosts();
  const bodies: [object, number][] = [
    [{ ...good, type: 'schedul' }, 400],
    [{ ...good, type: undefined }, 400],
    [{ ...good, type: 'update' }, 404],
    [{ ...good, type: 'update', posts: [{ ...good.posts[0], value: [{ ...good.posts[0].value[0], id: 'nobody' }] }] }, 404],
    [{ ...good, inter: -1 }, 400],
    [{ ...good, inter: 0.5 }, 400],
    // the second channel is not of the client: the first one is not written
    [{ ...good, posts: [good.posts[0], { ...good.posts[0], value: [{ ...good.posts[0].value[0], id: 'scheduled' }] }] }, 404],
  ];
  for (const [body, status] of bodies) {
    for (const route of ['/posts/validate', '/posts']) {
      expect([route, body, (await call('POST', API + route, { org: client, body })).status]).toEqual([route, body, status]);
    }
  }
  expect(await newPosts()).toBe(before);
});

// PLATFORM_API.md, "Pausing a client"
it('a client is paused by turning its channels off, and goes on when they are back', async () => {
  const start = inSeconds(0);
  const toggle = (action: string) => call('POST', `${API}/integrations/${channels.facebook}/${action}`, { org: client });
  const due = await create(client, makePost(channels.facebook, 'paused', settingsOf.facebook, later(10)));
  const daily = await create(client, makePost(channels.facebook, 'paused daily', settingsOf.facebook, { ...later(10), inter: 1 }));
  const after = await create(client, makePost(channels.facebook, 'resumed', settingsOf.facebook, later(35)));
  expect((await toggle('disable')).body.disabled).toBe(true);
  for (const id of [due, daily]) {
    expect(await inState(id, 'ERROR', client)).toMatchObject({ errorCode: 'channel_disabled' });
  }
  // what is kept to find out why does not have the credentials of the channel
  const [{ body }] = await prisma.errors.findMany({ where: { postId: due } });
  expect(body).toContain('paused');
  expect(body).not.toMatch(/token/i);

  // a series has the date of its first time: it is found by when it failed
  await prisma.post.update({ where: { id: daily }, data: { publishDate: new Date(Date.now() - 48 * 3600 * 1000) } });
  const failed = async (since: string) =>
    (await call('GET', `${API}/posts/list?state=ERROR&updatedSince=${since}`, { org: client })).body.posts.map((post: any) => post.id);
  expect((await failed(start)).sort()).toEqual([due, daily].sort());
  expect(await failed(inSeconds(60))).toEqual([]);
  expect((await toggle('enable')).body.disabled).toBe(false);
  await inState(after, 'PUBLISHED', client);
  expect(networks.published('paused')).toEqual([]);

  // the one that repeats stopped: it goes on from the date that it is given
  const next = inSeconds(24 * 3600);
  expect((await put(client, daily, 'date', { date: next, republish: true })).body).toMatchObject({ state: 'QUEUE', publishDate: next, intervalInDays: 1 });
});

describe('the changes', () => {
  const read = async (query: string) => (await call('GET', `${API}/platform/posts/changes?${query}`)).body;

  it('are read page by page, and what was written late still comes', async () => {
    const start = inSeconds(0);
    const ids: string[] = [];
    for (const text of ['A', 'B', 'C']) {
      ids.push(await create(client, makePost(channels.x, text, settingsOf.x, { type: 'draft' })));
    }
    const seen: string[] = [];
    let page = await read(`since=${start}&limit=2`);
    seen.push(...page.posts.map((post: any) => post.id));
    expect(page.hasMore).toBe(true);
    page = await read(`since=${page.cursor}&limit=2`);
    seen.push(...page.posts.map((post: any) => post.id));
    expect([seen, page.hasMore]).toEqual([ids, false]);

    // a change of two minutes ago that nobody could see until now
    await prisma.$executeRaw`update "Post" set state = 'ERROR', "updatedAt" = now() at time zone 'utc' - interval '2 minutes' where id = ${ids[1]}`;
    const again = await read(`since=${page.cursor}`);
    expect(again.posts.find((post: any) => post.id === ids[1])).toMatchObject({ state: 'ERROR' });

    // and one that is deleted is a change too
    await call('DELETE', `${API}/posts/${ids[2]}`, { org: client });
    expect((await read(`since=${page.cursor}`)).posts.find((post: any) => post.id === ids[2]).deleted).toBe(true);

    // what is old does not come again
    await prisma.$executeRaw`update "Post" set "updatedAt" = now() at time zone 'utc' - interval '1 hour'`;
    const old = await read(`since=${new Date(Date.now() - 3 * 3600 * 1000).toISOString()}`);
    expect(old.posts.length).toBeGreaterThan(3);
    expect(await read(`since=${old.cursor}`)).toEqual({ posts: [], hasMore: false, cursor: old.cursor });
    for (const since of ['', 'since=nothing']) {
      expect((await call('GET', `${API}/platform/posts/changes?${since}`)).status).toBe(400);
    }
  });

  it('and the channels that need somebody are only the ones of the clients', async () => {
    await prisma.integration.updateMany({ where: { id: { in: ['linkedin', channels.linkedin] } }, data: { refreshNeeded: true } });
    const { channels: list } = (await call('GET', `${API}/platform/channels/attention`)).body;
    expect(list.some((channel: any) => channel.organizationId === LIVE)).toBe(false);
    expect(list.filter((channel: any) => channel.organizationId === client)).toEqual([
      {
        id: channels.linkedin,
        name: 'linkedin',
        identifier: 'linkedin',
        organizationId: client,
        externalId: 'publishing',
        refreshNeeded: true,
        disabled: false,
      },
    ]);
    for (const path of ['posts/changes?since=2026-01-01', 'channels/attention']) {
      expect((await call('GET', `${API}/platform/${path}`, { key: 'live-key' })).status).toBe(403);
    }
  });
});
