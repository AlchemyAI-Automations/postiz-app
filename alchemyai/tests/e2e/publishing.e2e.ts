// What goes out goes out once, and not at all when somebody stopped it: each
// test puts the pause, the deletion, the new date or the crash at the worst
// moment.
// Only for the two tests that run a query of the servers in this process.
const mockActivity = { current: null as object | null };
jest.mock('@temporalio/activity', () => ({
  ...jest.requireActual('@temporalio/activity'),
  Context: {
    current: () => {
      if (!mockActivity.current) {
        throw new Error('Activity context not initialized');
      }
      return mockActivity.current;
    },
  },
}));
jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: () => ({}) },
}));

import {
  API,
  blogPost,
  call,
  connectBlog,
  create,
  eventOf,
  getPost,
  holding,
  inSeconds,
  inState,
  insertChannel,
  makePost,
  networks,
  newOrganization,
  prisma,
  published,
  setUp,
  sleep,
  tearDown,
  until,
  withoutWorker,
} from './support';

let org: string;
let blog: string;

const LOCK_POST = 'select id from "Post" where id = $1 for update';
const tweet = { who_can_reply_post: 'everyone' };
const image = [{ id: 'm', path: 'https://media.fake.test/square.png' }];

beforeAll(async () => {
  await setUp();
  org = await newOrganization('publishing');
  blog = (await connectBlog(org, 'blog-one.fake.test')).body.id;
  expect(typeof blog).toBe('string');
});
afterAll(tearDown);

const pause = (id = org) => call('POST', `${API}/organizations/${id}/pause`);
const resume = (id = org) => call('POST', `${API}/organizations/${id}/resume`);
const reschedule = (id: string, body: object) =>
  call('PUT', `${API}/posts/${id}/date`, { org, body });

describe('a new date', () => {
  // the database is slow at the moment when the post is due
  it('that came first is the only one', async () => {
    const id = await create(org, blogPost(blog, 'Raced', { type: 'schedule', date: inSeconds(5) }));
    const date = inSeconds(26);
    const moved = await holding(LOCK_POST, [id], async (release) => {
      await sleep(1000);
      const answer = reschedule(id, { date });
      // past its first date, with the new one still waiting to be written
      await sleep(8000);
      await release();
      return answer;
    });
    expect(moved.status).toBe(200);
    await sleep(Date.parse(date) - Date.now());
    await inState(id, 'PUBLISHED', org);
    await sleep(3000);
    const isOnTime = published('blog-one.fake.test', 'Raced').map(({ at }) => at >= Date.parse(date));
    expect(isOnTime).toEqual([true]);
  });

  // the date is accepted before the post is due, and written after it went out
  it('that came late does not send it again', async () => {
    const date = inSeconds(22);
    const id = await create(org, blogPost(blog, 'Late', { type: 'schedule', date: inSeconds(4) }));
    await prisma.$executeRawUnsafe(
      `create function slow_date() returns trigger language plpgsql as $$ begin perform pg_sleep(8); return null; end $$`
    );
    await prisma.$executeRawUnsafe(
      `create trigger slow_date before update of "publishDate" on "Post" for each statement execute function slow_date()`
    );
    const moved = await reschedule(id, { date });
    await prisma.$executeRawUnsafe('drop function slow_date cascade');
    await sleep(Date.parse(date) - Date.now() + 6000);
    expect({
      answer: [moved.status, moved.body.code],
      publications: published('blog-one.fake.test', 'Late').length,
      state: (await getPost(id, org)).state,
    }).toEqual({ answer: [409, 'post_changed'], publications: 1, state: 'PUBLISHED' });
  });

  it('is refused while the network is taking the post', async () => {
    let answer = () => {};
    const stop = networks.on(async ({ host, method, raw }) => {
      if (host === 'blog-one.fake.test' && method === 'POST' && raw.includes('Slow')) {
        await new Promise<void>((done) => (answer = done));
      }
      return undefined;
    });
    const id = await create(org, blogPost(blog, 'Slow'));
    await until('the network has it', () => published('blog-one.fake.test', 'Slow').length);

    expect((await reschedule(id, { date: inSeconds(1) })).status).toBe(409);
    expect((await reschedule(id, { date: inSeconds(1), republish: true })).status).toBe(409);
    expect((await call('PUT', `${API}/posts/${id}/status`, { org, body: { status: 'schedule' } })).status).toBe(409);
    const { posts } = blogPost(blog, 'Slow');
    const { thread, group } = await getPost(id, org);
    const edited = await call('POST', `${API}/posts`, {
      org,
      body: blogPost(blog, 'Slow', {
        type: 'schedule',
        posts: [{ ...posts[0], group, value: [{ ...posts[0].value[0], id: thread[0].id }] }],
      }),
    });
    expect(edited.status).toBe(409);

    answer();
    stop();
    await inState(id, 'PUBLISHED', org);
    await sleep(3000);
    expect(published('blog-one.fake.test', 'Slow')).toHaveLength(1);

    // and afterwards only when it is asked for
    expect((await reschedule(id, { date: inSeconds(0) })).body.code).toBe('republish_required');
    expect((await reschedule(id, { date: inSeconds(0), republish: true })).status).toBe(200);
    await until('the second one', () => published('blog-one.fake.test', 'Slow').length === 2);
  });
});

describe('a database that does not answer', () => {
  // the row of the post is held for longer than the check may take
  it('does not stop an organization that Creatia did not make', async () => {
    const own = await prisma.organization.findUniqueOrThrow({ where: { id: 'super' } });
    const channel = await insertChannel(own.id, 'x', 'token:secret', { internalId: 'x-of-super' });
    const id = await create(own.id, makePost(channel.id, 'Held for us', tweet, { type: 'schedule', date: inSeconds(4) }));
    await holding(LOCK_POST, [id], async () => {
      // checks every 20 seconds, and each one waits its 10
      await until('the tweet', () =>
        networks.to('api.x.com', 'POST', '/2/tweets').some(({ raw }) => raw.includes('Held for us')), 100);
    });
    await inState(id, 'PUBLISHED', own.id);
    await sleep(3000);
    expect(networks.to('api.x.com', 'POST', '/2/tweets').filter(({ raw }) => raw.includes('Held for us'))).toHaveLength(1);
  });

  it('holds the post of a client, that goes out once afterwards', async () => {
    const id = await create(org, blogPost(blog, 'Held', { type: 'schedule', date: inSeconds(4) }));
    await holding(LOCK_POST, [id], async () => {
      await sleep(20_000);
      expect(published('blog-one.fake.test', 'Held')).toEqual([]);
    });
    await inState(id, 'PUBLISHED', org);
    await sleep(3000);
    expect(published('blog-one.fake.test', 'Held')).toHaveLength(1);
  });
});

describe('a deleted channel', () => {
  it('takes no posts and sends none', async () => {
    const channel = (await connectBlog(org, 'blog-two.fake.test')).body.id as string;
    const id = await create(org, blogPost(channel, 'Too late', { type: 'schedule', date: inSeconds(6) }));
    // only the channel, as when the deletion of its posts did not get to run
    await prisma.integration.update({ where: { id: channel }, data: { deletedAt: new Date() } });

    for (const path of ['/posts', '/posts/validate']) {
      expect((await call('POST', API + path, { org, body: blogPost(channel, 'New') })).status).toBe(400);
    }
    expect((await inState(id, 'ERROR', org)).errorCode).toBe('channel_deleted');
    expect(published('blog-two.fake.test', 'Too late')).toEqual([]);
  });
});

describe('a pause', () => {
  const publications = (text: string) => ({
    facebook: networks.to('graph.facebook.com', 'POST', '/photo_stories').length,
    instagram: networks.to('graph.facebook.com', 'POST', '/media_publish').length,
    x: networks.to('api.x.com', 'POST', '/2/tweets').filter(({ raw }) => raw.includes(text)).length,
    linkedin: networks.to('api.linkedin.com', 'POST', '/rest/posts').filter(({ raw }) => raw.includes(text)).length,
  });
  const none = { facebook: 0, instagram: 0, x: 0, linkedin: 0 };

  // The four networks of the live instance prepare a post and publish it about
  // 20 seconds later, in another activity
  const prepare = async (client: string, text: string) => {
    const channel = async (network: string, token: string) => {
      const found = await prisma.integration.findFirst({ where: { organizationId: client, providerIdentifier: network } });
      return (found || (await insertChannel(client, network, token, { internalId: `${network}-${client}` }))).id;
    };
    // Instagram takes its time with the picture
    const stop = networks.on(({ query }) =>
      query.get('fields') === 'status_code,status' ? { body: { status_code: 'IN_PROGRESS' } } : undefined
    );
    const ids = [
      await create(client, makePost(await channel('facebook', 'fb'), text, { post_type: 'story' }, {}, image)),
      await create(client, makePost(await channel('instagram', 'a___b'), text, { post_type: 'post' }, {}, image)),
      await create(client, makePost(await channel('x', 'token:secret'), text, tweet)),
      await create(client, makePost(await channel('linkedin', 'li'), text, {})),
    ];
    await until('Facebook and Instagram have the picture', () =>
      networks.to('graph.facebook.com', 'POST', `/facebook-${client}/photos`).length &&
      networks.to('graph.facebook.com', 'GET').some(({ query }) => query.get('fields') === 'status_code,status'));
    // X and LinkedIn wait 20 seconds between preparing and publishing
    await sleep(6000);
    stop();
    return ids;
  };

  it('between preparing and publishing stops the four networks', async () => {
    const client = await newOrganization('paused-in-the-middle');
    const ids = await prepare(client, 'Paused in the middle');
    expect(publications('Paused in the middle')).toEqual(none);
    expect((await pause(client)).status).toBe(200);
    for (const id of ids) {
      expect((await inState(id, 'ERROR', client)).errorCode).toBe('organization_paused');
    }
    await resume(client);
    await sleep(25_000);
    expect(publications('Paused in the middle')).toEqual(none);

    // control: the same four, without a pause, do go out
    const published = await prepare(client, 'Not paused');
    for (const id of published) {
      await inState(id, 'PUBLISHED', client);
    }
    expect(publications('Not paused')).toEqual({ facebook: 1, instagram: 1, x: 1, linkedin: 1 });
  });

  it('stops the comments that a thread still had to send', async () => {
    const client = await newOrganization('paused-thread');
    const x = await insertChannel(client, 'x', 'token:secret');
    const body = makePost(x.id, 'Thread', tweet);
    body.posts[0].value.push({ content: '<p>Second tweet</p>', image: [], delay: 1 } as any);
    const id = await create(client, body);
    await until('the first tweet', () =>
      networks.to('api.x.com', 'POST', '/2/tweets').some(({ raw }) => raw.includes('Thread')));
    await pause(client);
    const post = await inState(id, 'ERROR', client, 120);
    expect(post).toMatchObject({ errorCode: 'organization_paused', releaseURL: expect.stringMatching(/status/) });
    expect(networks.to('api.x.com', 'POST', '/2/tweets').some(({ raw }) => raw.includes('Second tweet'))).toBe(false);
  });

  it('never lets out later what expired in it, with the worker up', async () => {
    const id = await create(org, blogPost(blog, 'Expired', { type: 'schedule', date: inSeconds(5) }));
    const future = await create(org, blogPost(blog, 'After', { type: 'schedule', date: inSeconds(45) }));
    const paused = await pause();
    expect((await pause()).body.pausedAt).toBe(paused.body.pausedAt);
    expect((await inState(id, 'ERROR', org)).errorCode).toBe('organization_paused');
    await until('post.failed', () => eventOf('post.failed', 'postId', id));
    expect((await resume()).body).toMatchObject({ paused: false, pausedAt: null });
    await inState(future, 'PUBLISHED', org);
    expect(published('blog-one.fake.test', 'Expired')).toEqual([]);

    // only when Creatia asks for it
    await reschedule(id, { date: inSeconds(1), republish: true });
    await inState(id, 'PUBLISHED', org);
    expect(published('blog-one.fake.test', 'Expired')).toHaveLength(1);
  });

  // nobody was there to see the pause: it began and ended before the post was
  // looked at
  it('never lets out later what expired in it, with the worker down', async () => {
    const id = await create(org, blogPost(blog, 'Nobody home', { type: 'schedule', date: inSeconds(6) }));
    const repeating = await create(org, blogPost(blog, 'Every day', { type: 'draft', inter: 1 }));
    await withoutWorker('platform', async () => {
      await pause();
      await sleep(8000);
      expect((await getPost(id, org)).state).toBe('QUEUE');
      await resume();
      expect(await getPost(id, org)).toMatchObject({ state: 'ERROR', errorCode: 'organization_paused' });
    });
    await until('post.failed', () => eventOf('post.failed', 'postId', id));
    await sleep(15_000);
    expect(published('blog-one.fake.test', 'Nobody home')).toEqual([]);
    expect((await getPost(id, org)).state).toBe('ERROR');
    await call('DELETE', `${API}/posts/${repeating}`, { org });
  });

  // saving one while it is paused starts its workflow anyway
  it('does not read the feed of an autopost until it is over', async () => {
    const client = await newOrganization('paused-feed');
    await connectBlog(client, 'blog-two.fake.test');
    const save = (name: string) =>
      call('POST', `${API}/autoposts`, {
        org: client,
        body: {
          title: name, url: `https://feeds.fake.test/${name}`, active: true, onSlot: false,
          syncLast: false, addPicture: false, generateContent: false, integrations: [],
        },
      });
    const reads = (name: string) => networks.to('feeds.fake.test', 'GET', `/${name}`).length;
    await pause(client);
    expect((await save('while-paused')).body.active).toBe(true);
    await sleep(10_000);
    const early = reads('while-paused');
    await resume(client);
    await save('afterwards');
    await until('the feed', () => reads('afterwards'), 30);
    expect(early).toBe(0);
  });

  // a plug runs hours after its post, with what it was then. Its activity looks
  // it up again with this query, that is run here over the same database
  it('or a change of mind stops a plug that was already waiting', async () => {
    const { IntegrationRepository } = require('@gitroom/nestjs-libraries/database/prisma/integrations/integration.repository');
    const model = { model: prisma };
    const encryption = { decryptFields: async (value: unknown) => value };
    const repository = new IntegrationRepository(model, model, model, model, model, model, encryption, model);

    const client = await newOrganization('paused-plug');
    const x = await insertChannel(client, 'x', 'token:secret');
    const { id } = await prisma.plugs.create({
      data: { organizationId: client, integrationId: x.id, plugFunction: 'autoRepostPost', data: '[]', activated: true },
    });
    const isThere = async () => !!(await repository.getPlug(id));
    const seen: Record<string, boolean> = { usual: await isThere() };
    await pause(client);
    seen.paused = await isThere();
    await resume(client);
    seen.resumed = await isThere();
    await call('PUT', `${API}/integrations/${x.id}/plugs/${id}/active`, { org: client, body: { active: false } });
    seen.inactive = await isThere();
    await prisma.plugs.update({ where: { id }, data: { activated: true } });
    await prisma.integration.update({ where: { id: x.id }, data: { deletedAt: new Date() } });
    seen.deletedChannel = await isThere();
    expect(seen).toEqual({ usual: true, paused: false, resumed: true, inactive: false, deletedChannel: false });
  });

  it('leaves the other clients alone', async () => {
    const other = await newOrganization('not-paused');
    const channel = (await connectBlog(other, 'blog-two.fake.test')).body.id;
    await pause();
    await inState(await create(other, blogPost(channel, 'Another client')), 'PUBLISHED', other);
    await resume();
  });
});

describe('the events', () => {
  it('are one per change, with a version that grows', async () => {
    const stop = networks.on(({ host, method, raw }) =>
      host === 'blog-one.fake.test' && method === 'POST' && raw.includes('Twice')
        ? { status: 403, body: { code: 'rest_cannot_create' } }
        : undefined
    );
    const id = await create(org, blogPost(blog, 'Twice'));
    const failed = await until('post.failed', () => eventOf('post.failed', 'postId', id));
    stop();
    expect((await reschedule(id, { date: inSeconds(0), republish: true })).status).toBe(200);
    const done = await until('post.published', () => eventOf('post.published', 'postId', id));
    expect(done.body.version).toBeGreaterThan(failed.body.version);
    expect(done.body.occurredAt > failed.body.occurredAt).toBe(true);
    await sleep(5000);
    const rows = await prisma.platformEvent.findMany({ where: { postId: id }, orderBy: { sequence: 'asc' } });
    expect(rows.map(({ type, deliveredAt }) => [type, !!deliveredAt])).toEqual([
      ['post.failed', true],
      ['post.published', true],
    ]);
  });

  it('wait in the database while the worker is down', async () => {
    let isDown = true;
    const stop = networks.on(({ host }) =>
      host === 'creatia.fake.test' && isDown ? { status: 500 } : undefined
    );
    const id = await create(org, blogPost(blog, 'Waiting'));
    const first = await until('an attempt', () => eventOf('post.published', 'postId', id));
    await withoutWorker('platform', async () => {
      const row = await prisma.platformEvent.findUniqueOrThrow({ where: { id: first.body.id } });
      expect(row).toMatchObject({ deliveredAt: null, lastError: 'The events receiver answered 500' });
      isDown = false;
    });
    await until('the delivery', async () =>
      (await prisma.platformEvent.findUniqueOrThrow({ where: { id: first.body.id } })).deliveredAt);
    stop();
    const attempts = networks.deliveries.filter(({ body }) => body.postId === id);
    expect(attempts.length).toBeGreaterThan(1);
    expect(new Set(attempts.map(({ raw }) => raw)).size).toBe(1);
  });

  // the update of a post is an activity: when its answer is lost, it runs again
  it('are one when the same change is written twice', async () => {
    const { PostsRepository } = require('@gitroom/nestjs-libraries/database/prisma/posts/posts.repository');
    const model = { model: prisma };
    const repository = new PostsRepository(model, model, model, model, model, model, {});
    const { id } = await prisma.post.create({
      data: {
        organizationId: org, integrationId: blog, state: 'QUEUE', publishDate: new Date(), content: 'x', group: 'twice',
      },
    });
    const run = (runId: string, activityId: string) => {
      mockActivity.current = { info: { activityId, workflowExecution: { workflowId: `post_${id}`, runId } } };
    };
    process.env.CREATIA_EVENTS_URL = 'on';
    run('run-1', '7');
    await repository.updatePost(id, '1', 'https://blog-one.fake.test/1');
    await repository.updatePost(id, '1', 'https://blog-one.fake.test/1');
    delete process.env.CREATIA_EVENTS_URL;
    mockActivity.current = null;
    expect(await prisma.platformEvent.count({ where: { postId: id } })).toBe(1);
    await until('the event', () => eventOf('post.published', 'postId', id));
  });

  it('are written with the change that they tell about, or none is', async () => {
    const client = await newOrganization('together');
    const channel = (await connectBlog(client, 'blog-two.fake.test')).body.id;
    // it expired, and no workflow knows about it
    const { id } = await prisma.post.create({
      data: {
        organizationId: client, integrationId: channel, state: 'QUEUE', publishDate: new Date(), content: 'x', group: 'together',
      },
    });
    await pause(client);
    await prisma.$executeRawUnsafe(
      `create function no_events() returns trigger language plpgsql as $$ begin raise exception 'no room for events'; end $$`
    );
    await prisma.$executeRawUnsafe(
      `create trigger no_events before insert on "PlatformEvent" for each row execute function no_events()`
    );
    const failed = await resume(client);
    await prisma.$executeRawUnsafe('drop function no_events cascade');
    expect(failed.status).toBe(500);
    expect((await getPost(id, client)).state).toBe('QUEUE');
    expect((await call('GET', `${API}/organizations/${client}`)).body.paused).toBe(true);

    await resume(client);
    expect((await getPost(id, client)).state).toBe('ERROR');
    await until('post.failed', () => eventOf('post.failed', 'postId', id));
  });

  it('do not warn about a channel that is connected again', async () => {
    const client = await newOrganization('reconnected');
    const channel = (await connectBlog(client, 'blog-two.fake.test')).body.id;
    let isDown = true;
    const stop = networks.on(({ host, method, raw }) =>
      host === 'creatia.fake.test' && isDown
        ? { status: 500 }
        : host === 'blog-two.fake.test' && method === 'POST' && raw.includes('No session')
        ? { status: 401, body: { code: 'rest_not_logged_in' } }
        : undefined
    );
    const id = await create(client, blogPost(channel, 'No session'));
    const warning = await until('the warning', () => eventOf('channel.reconnect_needed', 'integrationId', channel));
    expect(warning.body).toMatchObject({
      orgId: client,
      externalId: 'reconnected',
      integration: 'wordpress',
      postId: null,
      state: 'RECONNECT_NEEDED',
      errorCode: 'channel_reconnect_needed',
    });
    expect((await call('GET', `${API}/integrations/${channel}`, { org: client })).body.refreshNeeded).toBe(true);

    const again = await connectBlog(client, 'blog-two.fake.test', {}, { refresh: channel });
    expect(again.body).toMatchObject({ id: channel, refreshNeeded: false });
    // another account does not take the place of the channel
    expect((await connectBlog(client, 'blog-one.fake.test', {}, { refresh: channel })).status).toBe(409);

    const upAt = Date.now();
    isDown = false;
    // longer than the wait before the next attempt
    await sleep(35_000);
    stop();
    const late = networks.deliveries.filter(
      ({ body, at }) => at >= upAt && body.type === 'channel.reconnect_needed' && body.integrationId === channel
    );
    expect(late).toEqual([]);
    expect((await until('post.failed', () => eventOf('post.failed', 'postId', id))).body.errorCode).toBe('channel_reconnect_needed');
  });
});
