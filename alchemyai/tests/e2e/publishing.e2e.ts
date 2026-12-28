// How the posts of a client of Creatia go out: once, and not at all when
// somebody stopped them. Each test puts the pause, the deletion, the new date
// or the crash at the worst moment.
jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: () => ({}) },
}));

import { execFileSync } from 'node:child_process';
import { changeVersion } from './version.change';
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

const BLOG = 'blog-one.fake.test';
const LOCK_POST = 'select id from "Post" where id = $1 for update';
const tweet = { who_can_reply_post: 'everyone' };
const image = [{ id: 'm', path: 'https://media.fake.test/square.png' }];
const DAY = 24 * 3600 * 1000;

// Almost all the time here is waiting: a network that takes 20 seconds, a server
// that gives a worker up after 3 minutes. What does not disturb the rest runs at
// the same time from the beginning, each one with a client of its own.
type Scenario = (org: string, blog: string) => Promise<void>;
const scenarios: Record<string, { run: Scenario; result?: Promise<void> }> = {};
const together = (name: string, run: Scenario) => {
  scenarios[name] = { run };
  it(name, () => scenarios[name].result);
};
// It stops the worker or takes a table away: when the others are over, and one
// at a time
const alone = (name: string, run: () => Promise<void>) =>
  it(
    name,
    async () => {
      await Promise.allSettled(Object.values(scenarios).map(({ result }) => result));
      await run();
    },
    600_000
  );
const newClient = async (name: string) => {
  const org = await newOrganization(name);
  return [org, (await connectBlog(org, BLOG)).body.id as string] as const;
};

let org: string;
let blog: string;
let versions: Promise<unknown>;

beforeAll(async () => {
  await setUp();
  [org, blog] = await newClient('publishing');
  expect(typeof blog).toBe('string');
  versions = Promise.all([
    changeVersion('upgrade', 'upgrade-base', 'upgrade-head', 3400),
    changeVersion('rollback', 'rollback-head', 'rollback-base', 3500),
  ]);
  versions.catch(() => {});
  Object.values(scenarios).forEach((scenario, index) => {
    scenario.result = newClient(`together-${index}`).then((client) => scenario.run(...client));
    scenario.result.catch(() => {});
  });
});
afterAll(tearDown);

const pause = (id: string) => call('POST', `${API}/organizations/${id}/pause`);
const resume = (id: string) => call('POST', `${API}/organizations/${id}/resume`);
const reschedule = (org: string, id: string, body: object) =>
  call('PUT', `${API}/posts/${id}/date`, { org, body });
const later = (date: string) => ({ type: 'schedule', date });
const rowsOf = (postId: string) =>
  prisma.platformPublication.findMany({ where: { postId }, orderBy: { createdAt: 'asc' } });
const tweets = (text: string) => networks.to('api.x.com', 'POST', '/2/tweets').filter(({ raw }) => raw.includes(text));

// A network that has the request and does not answer yet
const keepWaiting = (host: string, text: string) => {
  let answer = () => {};
  const isAnswered = new Promise<void>((done) => (answer = done));
  const release = networks.on(async (request) => {
    if (request.host === host && request.method === 'POST' && request.raw.includes(text)) {
      await isAnswered;
    }
    return undefined;
  });
  return () => {
    answer();
    release();
  };
};

// A table that is not there: every query over it fails
const without = async (table: string, run: () => Promise<void>) => {
  await prisma.$executeRawUnsafe(`alter table "${table}" rename to "${table}_away"`);
  try {
    await run();
  } finally {
    await prisma.$executeRawUnsafe(`alter table "${table}_away" rename to "${table}"`);
  }
};
// The writes of some rows of a table fail
const refusing = async (event: string, table: string, rows: string, run: () => Promise<void>) => {
  const name = `refuse_${table.toLowerCase()}`;
  await prisma.$executeRawUnsafe(
    `create function ${name}() returns trigger language plpgsql as $$ begin if ${rows} then raise exception 'refused by the test'; end if; return new; end $$`
  );
  await prisma.$executeRawUnsafe(`create trigger ${name} before ${event} on "${table}" for each row execute function ${name}()`);
  try {
    await run();
  } finally {
    await prisma.$executeRawUnsafe(`drop function ${name} cascade`);
  }
};

describe('a new date', () => {
  together('that is written while the post is due wins, and it is the only one', async (org, blog) => {
    const due = inSeconds(12);
    const id = await create(org, blogPost(blog, 'Raced', later(due)));
    const date = inSeconds(32);
    const moved = await holding(LOCK_POST, [id], async (release) => {
      const answer = reschedule(org, id, { date });
      // past its first date, with the new one still waiting to be written
      await sleep(Date.parse(due) - Date.now() + 5000);
      await release();
      return answer;
    });
    expect(moved.status).toBe(200);
    await sleep(Date.parse(date) - Date.now());
    await inState(id, 'PUBLISHED', org);
    await sleep(3000);
    expect(published(BLOG, 'Raced').map(({ at }) => at >= Date.parse(date))).toEqual([true]);
    expect((await rowsOf(id)).map(({ phase }) => phase)).toEqual(['cancelled', 'published']);
  });

  // it was read as not published, and it is written after it went out
  alone('that was decided before it went out does not send it again', async () => {
    const answer = keepWaiting(BLOG, 'Late');
    const id = await create(org, blogPost(blog, 'Late'));
    await until('the network has it', () => published(BLOG, 'Late').length);
    const moved = await holding('lock table "TagsPosts" in access exclusive mode', [], async (release) => {
      const reply = reschedule(org, id, { date: inSeconds(2), republish: true });
      await sleep(2000);
      answer();
      await until('the result', async () =>
        (await prisma.post.findUniqueOrThrow({ where: { id } })).state === 'PUBLISHED');
      await release();
      return reply;
    });
    expect([moved.status, moved.body.code]).toEqual([409, 'post_changed']);
    await sleep(6000);
    expect(published(BLOG, 'Late')).toHaveLength(1);
  });

  together('or any other change is refused while the network is taking the post', async (org, blog) => {
    const answer = keepWaiting(BLOG, 'Slow');
    const id = await create(org, blogPost(blog, 'Slow'));
    await until('the network has it', () => published(BLOG, 'Slow').length);

    const { thread, group } = await getPost(id, org);
    const { posts } = blogPost(blog, 'Slow');
    const edited = (type: string) =>
      blogPost(blog, 'Slow', {
        type,
        posts: [{ ...posts[0], group, value: [{ ...posts[0].value[0], id: thread[0].id }] }],
      });
    expect((await reschedule(org, id, { date: inSeconds(1) })).status).toBe(409);
    for (const [method, path, body] of [
      ['PUT', `/posts/${id}/date`, { date: inSeconds(1), republish: true }],
      ['PUT', `/posts/${id}/status`, { status: 'schedule' }],
      ['PUT', `/posts/${id}/status`, { status: 'draft' }],
      ['POST', '/posts', edited('schedule')],
      ['POST', '/posts', edited('update')],
    ] as const) {
      const reply = await call(method, API + path, { org, body });
      expect([path, reply.status, reply.body.code]).toEqual([path, 409, 'post_changed']);
    }

    answer();
    await inState(id, 'PUBLISHED', org);
    await sleep(4000);
    expect(published(BLOG, 'Slow')).toHaveLength(1);

    // and afterwards only when it is asked for
    expect((await reschedule(org, id, { date: inSeconds(0) })).body.code).toBe('republish_required');
    expect((await call('POST', `${API}/posts`, { org, body: edited('schedule') })).body.code).toBe('republish_required');
    expect((await call('PUT', `${API}/posts/${id}/status`, { org, body: { status: 'schedule' } })).body.code).toBe('republish_required');
    expect((await reschedule(org, id, { date: inSeconds(0), republish: true })).status).toBe(200);
    await until('the second one', () => published(BLOG, 'Slow').length === 2);
  });

  together('and the content are written together, or none is', async (org, blog) => {
    const id = await create(org, blogPost(blog, 'Whole', later(inSeconds(12))));
    const [before] = await rowsOf(id);
    const { thread, group } = await getPost(id, org);
    const { posts } = blogPost(blog, 'Broken', later(inSeconds(3600)));
    // the second write of the change fails, after the first one
    await refusing('update', 'Post', `new.content like '%Broken%'`, async () => {
      const reply = await call('POST', `${API}/posts`, {
        org,
        body: blogPost(blog, 'Broken', {
          ...later(inSeconds(3600)),
          posts: [{ ...posts[0], group, value: [{ ...posts[0].value[0], id: thread[0].id }] }],
        }),
      });
      expect(reply.status).toBe(500);
    });
    expect(await rowsOf(id)).toMatchObject([{ id: before.id, open: true, dueAt: before.dueAt }]);
    await inState(id, 'PUBLISHED', org);
    expect(published(BLOG, 'Whole')).toHaveLength(1);
  });
});

describe('a run that dies', () => {
  let lost: string;

  // the network accepts it, and the answer is lost with the worker
  alone('after sending', async () => {
    const answer = keepWaiting(BLOG, 'Lost');
    lost = await create(org, blogPost(blog, 'Lost'));
    await until('the network has it', () => published(BLOG, 'Lost').length);
    await withoutWorker(async () => answer());
  });

  alone('before sending anything is repeated by itself', async () => {
    const x = await insertChannel(org, 'x', 'token:secret');
    // X is prepared and publishes 20 seconds later: the database fails then
    const half = await create(org, makePost(x.id, 'Half way', tweet));
    await until('it is prepared', async () => (await rowsOf(half))[0]?.phase === 'pending');
    let direct = '';
    await without('PlatformPause', async () => {
      direct = await create(org, blogPost(blog, 'Unlucky'));
      await sleep(30_000);
      expect([tweets('Half way').length, published(BLOG, 'Unlucky').length]).toEqual([0, 0]);
      expect((await getPost(direct, org)).state).toBe('QUEUE');
    });
    await inState(direct, 'PUBLISHED', org, 120);
    await inState(half, 'PUBLISHED', org, 120);
    expect([tweets('Half way').length, published(BLOG, 'Unlucky').length]).toEqual([1, 1]);
  });

  // Temporal lost it, or somebody ended it: the row is all there is
  alone('without leaving a trace in Temporal is settled whatever its date', async () => {
    const answer = keepWaiting(BLOG, 'Traceless');
    const sent = await create(org, blogPost(blog, 'Traceless'));
    await until('the network has it', () => published(BLOG, 'Traceless').length);
    const [row] = await rowsOf(sent);
    execFileSync('temporal', ['workflow', 'terminate', '--namespace', 'platform', '--workflow-id', `platform_${row.id}`, '--reason', 'test']);
    answer();
    await prisma.$executeRawUnsafe(
      `update "PlatformPublication" set "updatedAt" = now() - interval '3 days', "dueAt" = now() - interval '3 days' where id = '${row.id}'`
    );
    // this one was only being prepared
    const id = await create(org, blogPost(blog, 'Left behind', later(inSeconds(3600))));
    await prisma.$executeRawUnsafe(
      `update "PlatformPublication" set phase = 'preparing', "runId" = 'gone', "dueAt" = now(), "updatedAt" = now() - interval '1 hour' where "postId" = '${id}'`
    );
    expect((await inState(sent, 'ERROR', org, 150)).errorCode).toBe('unconfirmed');
    await inState(id, 'PUBLISHED', org, 150);
    expect([published(BLOG, 'Traceless').length, published(BLOG, 'Left behind').length]).toEqual([1, 1]);
  });

  // the server waits three minutes for a sign of the worker that died
  alone('is never repeated then, and says that nobody knows', async () => {
    expect((await inState(lost, 'ERROR', org, 400)).errorCode).toBe('unconfirmed');
    expect(published(BLOG, 'Lost')).toHaveLength(1);
  });
});

describe('the cycle that starts them', () => {
  alone('sends what is a little late when it comes back, and not what is an hour late', async () => {
    const soon = await create(org, blogPost(blog, 'A little late', later(inSeconds(4))));
    const old = await create(org, blogPost(blog, 'Hours late', later(inSeconds(3600))));
    await withoutWorker(async () => {
      await prisma.$executeRawUnsafe(
        `update "PlatformPublication" set "dueAt" = now() - interval '61 minutes' where "postId" = '${old}'`
      );
      await sleep(10_000);
      expect((await getPost(soon, org)).state).toBe('QUEUE');
    });
    await inState(soon, 'PUBLISHED', org);
    const post = await inState(old, 'ERROR', org);
    expect(post).toMatchObject({ errorCode: 'too_late', error: expect.stringMatching(/was not published/) });
    expect(published(BLOG, 'Hours late')).toEqual([]);
    expect((await until('post.failed', () => eventOf('post.failed', 'postId', old))).body.errorCode).toBe('too_late');
  });

  alone('goes on after a turn that failed', async () => {
    let id = '';
    await without('PlatformPublication', () => sleep(6000));
    id = await create(org, blogPost(blog, 'After a bad turn'));
    await inState(id, 'PUBLISHED', org);
  });
});

describe('a deleted channel', () => {
  together('takes no posts and sends none', async (org, blog) => {
    const channel = (await connectBlog(org, 'blog-two.fake.test')).body.id as string;
    const id = await create(org, blogPost(channel, 'Too late', later(inSeconds(6))));
    // only the channel, as when the deletion of its posts did not get to run
    await prisma.integration.update({ where: { id: channel }, data: { deletedAt: new Date() } });

    for (const path of ['/posts', '/posts/validate']) {
      expect((await call('POST', API + path, { org, body: blogPost(channel, 'New') })).status).toBe(400);
    }
    expect((await inState(id, 'ERROR', org)).errorCode).toBe('channel_deleted');
    expect(published('blog-two.fake.test', 'Too late')).toEqual([]);
  });

  together('or a paused organization sends nothing more, in the middle of a post', async (org, blog) => {
    for (const [end, errorCode] of [
      [(client: string, id: string) => prisma.integration.update({ where: { id }, data: { deletedAt: new Date() } }), 'channel_deleted'],
      [(client: string) => pause(client), 'organization_paused'],
    ] as const) {
      const client = await newOrganization(`middle-${errorCode}`);
      const page = await insertChannel(client, 'facebook', 'fb', { internalId: `page-${errorCode}` });
      // the picture is on its way, and then comes the post with it
      let answer = () => {};
      const release = networks.on(async ({ path }) => {
        if (path.endsWith(`/page-${errorCode}/photos`)) {
          await new Promise<void>((done) => (answer = done));
        }
        return undefined;
      });
      const id = await create(client, makePost(page.id, 'In the middle', { post_type: 'post' }, {}, image));
      await until('the picture', () => networks.to('graph.facebook.com', 'POST', `/page-${errorCode}/photos`).length);
      await end(client, page.id);
      answer();
      release();
      expect((await inState(id, 'ERROR', client)).errorCode).toBe(errorCode);
      expect(networks.to('graph.facebook.com', 'POST', `/page-${errorCode}/feed`)).toEqual([]);
    }
  });
});

describe('a pause', () => {
  const publications = (client: string, text: string) => ({
    facebook: networks.to('graph.facebook.com', 'POST', `/facebook-${client}/photo_stories`).length,
    instagram: networks.to('graph.facebook.com', 'POST', `/instagram-${client}/media_publish`).length,
    x: tweets(text).length,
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
    const isAsked = ({ path, query }: { path: string; query: URLSearchParams }) =>
      path.includes(`instagram-${client}`) && query.get('fields') === 'status_code,status';
    const before = networks.requests.filter(isAsked).length;
    const release = networks.on((request) => (isAsked(request) ? { body: { status_code: 'IN_PROGRESS' } } : undefined));
    const ids = [
      await create(client, makePost(await channel('facebook', 'fb'), text, { post_type: 'story' }, {}, image)),
      await create(client, makePost(await channel('instagram', 'a___b'), text, { post_type: 'post' }, {}, image)),
      await create(client, makePost(await channel('x', 'token:secret'), text, tweet)),
      await create(client, makePost(await channel('linkedin', 'li'), text, {})),
    ];
    await until('Facebook and Instagram have the picture', () =>
      networks.to('graph.facebook.com', 'POST', `/facebook-${client}/photos`).length &&
      networks.requests.filter(isAsked).length > before);
    // X and LinkedIn wait 20 seconds between preparing and publishing
    await sleep(6000);
    release();
    return ids;
  };

  together('between preparing and publishing stops the four networks', async (org, blog) => {
    const client = await newOrganization('paused-in-the-middle');
    const ids = await prepare(client, 'Paused in the middle');
    expect(publications(client, 'Paused in the middle')).toEqual(none);
    expect((await pause(client)).status).toBe(200);
    for (const id of ids) {
      expect((await inState(id, 'ERROR', client)).errorCode).toBe('organization_paused');
    }
    await resume(client);
    await sleep(25_000);
    expect(publications(client, 'Paused in the middle')).toEqual(none);

    // control: the same four, without a pause, do go out
    const sent = await prepare(client, 'Not paused');
    for (const id of sent) {
      await inState(id, 'PUBLISHED', client);
    }
    expect(publications(client, 'Not paused')).toEqual({ facebook: 1, instagram: 1, x: 1, linkedin: 1 });
  });

  together('stops the comments that a thread still had to send', async (org, blog) => {
    const client = await newOrganization('paused-thread');
    const x = await insertChannel(client, 'x', 'token:secret');
    const thread = (text: string) => {
      const body = makePost(x.id, text, tweet);
      body.posts[0].value.push(
        { content: `<p>${text} two</p>`, image: [], delay: 0 } as any,
        { content: `<p>${text} three</p>`, image: [], delay: 1 } as any
      );
      return body;
    };
    const id = await create(client, thread('Thread'));
    await until('the second tweet', () => tweets('Thread two').length);
    await pause(client);
    const post = await inState(id, 'ERROR', client, 120);
    expect(post).toMatchObject({ errorCode: 'organization_paused', releaseURL: expect.stringMatching(/status/) });
    expect(tweets('Thread three')).toEqual([]);

    // control, and each one answers to the one before
    await resume(client);
    const whole = await create(client, thread('Whole'));
    await until('the third tweet', () => tweets('Whole three').length, 120);
    await until('the end', async () => (await rowsOf(whole))[0].phase === 'published');
    const replies = tweets('Whole').map(({ raw }) => JSON.parse(raw).reply?.in_reply_to_tweet_id);
    const released = await prisma.post.findMany({ where: { OR: [{ id: whole }, { group: (await getPost(whole, client)).group }] }, orderBy: { createdAt: 'asc' } });
    expect(replies).toEqual([undefined, released[0].releaseId, released[1].releaseId]);
  });

  together('never lets out later what expired in it, with the worker up', async (org, blog) => {
    const id = await create(org, blogPost(blog, 'Expired', later(inSeconds(5))));
    const future = await create(org, blogPost(blog, 'After', later(inSeconds(25))));
    const paused = await pause(org);
    expect((await pause(org)).body.pausedAt).toBe(paused.body.pausedAt);
    expect((await inState(id, 'ERROR', org)).errorCode).toBe('organization_paused');
    await until('post.failed', () => eventOf('post.failed', 'postId', id));
    expect((await resume(org)).body).toMatchObject({ paused: false, pausedAt: null });
    await inState(future, 'PUBLISHED', org);
    expect(published(BLOG, 'Expired')).toEqual([]);

    // only when Creatia asks for it
    await reschedule(org, id, { date: inSeconds(1), republish: true });
    await inState(id, 'PUBLISHED', org);
    expect(published(BLOG, 'Expired')).toHaveLength(1);
  });

  // nobody was there to see them: two pauses began and ended meanwhile
  alone('never lets out later what expired in one of several, with the worker down', async () => {
    const due = inSeconds(14);
    const id = await create(org, blogPost(blog, 'Nobody home', later(due)));
    const repeating = await create(org, blogPost(blog, 'Every day', { inter: 1 }));
    await inState(repeating, 'PUBLISHED', org);
    // before the pause, and late only because nobody was there
    let early = '';
    await withoutWorker(async () => {
      early = await create(org, blogPost(blog, 'Before the pause'));
      await prisma.platformPublication.updateMany({
        where: { postId: repeating, open: true },
        data: { dueAt: new Date(due) },
      });
      await sleep(2000);
      await pause(org);
      await sleep(Date.parse(due) - Date.now() + 2000);
      await resume(org);
      await pause(org);
      await resume(org);
    });
    expect((await inState(id, 'ERROR', org)).errorCode).toBe('organization_paused');
    expect((await inState(repeating, 'ERROR', org)).errorCode).toBe('organization_paused');
    await inState(early, 'PUBLISHED', org);
    await sleep(5000);
    expect([published(BLOG, 'Nobody home').length, published(BLOG, 'Every day').length]).toEqual([0, 1]);
    // the date of the pause is lost, the next one is not
    const rows = await rowsOf(repeating);
    expect(rows.map(({ phase }) => phase)).toEqual(['published', 'failed', 'waiting']);
    expect(rows[2].dueAt.getTime() - rows[1].dueAt.getTime()).toBe(DAY);
    await call('DELETE', `${API}/posts/${repeating}`, { org });
  });

  // saving one while it is paused starts its workflow anyway
  together('does not read the feed of an autopost until it is over', async (org, blog) => {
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

  together('leaves the other clients alone', async (org, blog) => {
    const other = await newOrganization('not-paused');
    const channel = (await connectBlog(other, 'blog-two.fake.test')).body.id;
    await pause(org);
    await inState(await create(other, blogPost(channel, 'Another client')), 'PUBLISHED', other);
    await resume(org);
  });
});

// A plug runs hours after its post. Its activity goes through this service, that
// is run here over the same database
describe('a plug', () => {
  alone('asks if it is still wanted, before starting and right before sending', async () => {
    const { PlatformPublicationsRepository } = require('@gitroom/nestjs-libraries/platform/platform.publications.repository');
    const { PlatformPublicationsService } = require('@gitroom/nestjs-libraries/platform/platform.publications.service');
    const { beforeProviderRequest } = require('@gitroom/nestjs-libraries/platform/platform.gate');
    const model = { model: prisma };
    const service = new PlatformPublicationsService(
      new PlatformPublicationsRepository(model, model, model, model, model, model, {}), {}
    );
    const client = await newOrganization('plugs');
    const x = await insertChannel(client, 'x', 'token:secret');
    const { id: plugId } = await prisma.plugs.create({
      data: { organizationId: client, integrationId: x.id, plugFunction: 'autoRepostPost', data: '[]' },
    });
    const postId = await create(client, makePost(x.id, 'With a plug', tweet, { type: 'draft' }));
    const { id } = await prisma.platformPublication.create({
      data: { organizationId: client, postId, dueAt: new Date(), phase: 'published', open: null },
    });

    // the same steps as X: read the likes, wait, and repost
    const run = async (dueAt = new Date(), meanwhile: () => Promise<unknown> = async () => {}) => {
      let isDone = false;
      await service.plug(id, { plugId, dueAt }, async () => {
        await meanwhile();
        await beforeProviderRequest();
        return (isDone = true);
      });
      return isDone;
    };
    const active = (value: boolean) =>
      call('PUT', `${API}/integrations/${x.id}/plugs/${plugId}/active`, { org: client, body: { active: value } });

    expect(await run()).toBe(true);
    expect(await run(undefined, () => active(false))).toBe(false);
    expect(await run()).toBe(false);
    await active(true);
    expect(await run(undefined, () => pause(client))).toBe(false);
    const duringThePause = new Date();
    await sleep(50);
    await resume(client);
    expect(await run(duringThePause)).toBe(false);
    expect(await run()).toBe(true);
    await prisma.integration.update({ where: { id: x.id }, data: { deletedAt: new Date() } });
    expect(await run()).toBe(false);
  });
});

describe('a post that repeats', () => {
  together('has a publication of its own every time', async (org, blog) => {
    const id = await create(org, blogPost(blog, 'Again', { inter: 1 }));
    await inState(id, 'PUBLISHED', org);
    const [first, next] = await rowsOf(id);
    expect([first.phase, next.phase]).toEqual(['published', 'waiting']);
    expect(next.dueAt.getTime() - first.dueAt.getTime()).toBe(DAY);

    await prisma.platformPublication.update({ where: { id: next.id }, data: { dueAt: new Date() } });
    await until('the second time', () => published(BLOG, 'Again').length === 2);
    await until('the third one', async () => (await rowsOf(id)).length === 3);
    expect((await rowsOf(id)).map(({ phase }) => phase)).toEqual(['published', 'published', 'waiting']);

    // another content does not move its dates, a draft ends them
    const [, , third] = await rowsOf(id);
    expect((await call('PUT', `${API}/posts/${id}/settings`, { org, body: { settings: { title: 'Again and again' } } })).status).toBeLessThan(500);
    expect((await rowsOf(id))[2]).toMatchObject({ id: third.id, open: true });
    expect((await call('PUT', `${API}/posts/${id}/status`, { org, body: { status: 'draft' } })).status).toBe(200);
    expect((await rowsOf(id)).map(({ open }) => open)).toEqual([null, null, null]);
  });
});

describe('the events', () => {
  together('are only of the clients of Creatia', async (org, blog) => {
    const channel = await insertChannel('super', 'x', 'token:secret', { internalId: 'x-of-super' });
    const id = await create('super', makePost(channel.id, 'Our own', tweet));
    await inState(id, 'PUBLISHED', 'super');
    await prisma.integration.update({ where: { id: channel.id }, data: { refreshNeeded: true } });
    await sleep(15_000);
    expect(await prisma.platformEvent.count({ where: { OR: [{ postId: id }, { integrationId: channel.id }] } })).toBe(0);
    expect(await rowsOf(id)).toEqual([]);
  });

  together('are one per result, with a version that grows', async (org, blog) => {
    const release = networks.on(({ host, method, raw }) =>
      host === BLOG && method === 'POST' && raw.includes('Twice')
        ? { status: 403, body: { code: 'rest_cannot_create' } }
        : undefined
    );
    const id = await create(org, blogPost(blog, 'Twice'));
    const failed = await until('post.failed', () => eventOf('post.failed', 'postId', id));
    release();
    expect((await reschedule(org, id, { date: inSeconds(0), republish: true })).status).toBe(200);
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

  alone('wait in the database while the worker is down', async () => {
    let isDown = true;
    const release = networks.on(({ host }) => (host === 'creatia.fake.test' && isDown ? { status: 500 } : undefined));
    const id = await create(org, blogPost(blog, 'Waiting'));
    const first = await until('an attempt', () => eventOf('post.published', 'postId', id));
    await withoutWorker(async () => {
      const row = await prisma.platformEvent.findUniqueOrThrow({ where: { id: first.body.id } });
      expect(row).toMatchObject({ deliveredAt: null, lastError: 'The events receiver answered 500' });
      isDown = false;
    });
    await until('the delivery', async () =>
      (await prisma.platformEvent.findUniqueOrThrow({ where: { id: first.body.id } })).deliveredAt);
    release();
    const attempts = networks.deliveries.filter(({ body }) => body.postId === id);
    expect(attempts.length).toBeGreaterThan(1);
    expect(new Set(attempts.map(({ raw }) => raw)).size).toBe(1);
  });

  together('are written with the result that they tell about, once, however long it takes', async (org, blog) => {
    let id = '';
    await refusing('insert', 'PlatformEvent', `(select content from "Post" where id = new."postId") like '%Together%'`, async () => {
      id = await create(org, blogPost(blog, 'Together'));
      await until('the network has it', () => published(BLOG, 'Together').length);
      await sleep(5000);
      expect(await getPost(id, org)).toMatchObject({ state: 'QUEUE', releaseURL: null });
    });
    await inState(id, 'PUBLISHED', org);
    await until('post.published', () => eventOf('post.published', 'postId', id));
    await sleep(3000);
    expect(await prisma.platformEvent.count({ where: { postId: id } })).toBe(1);
    expect(published(BLOG, 'Together')).toHaveLength(1);
  });

  together('do not warn about a channel that is connected again', async (org, blog) => {
    const client = await newOrganization('reconnected');
    const channel = (await connectBlog(client, 'blog-two.fake.test')).body.id;
    let isDown = true;
    const release = networks.on(({ host, method, raw }) =>
      host === 'creatia.fake.test' && isDown && raw.includes(client)
        ? { status: 500 }
        : host === 'blog-two.fake.test' && method === 'POST' && raw.includes('No session')
        ? { status: 401, body: { code: 'rest_not_logged_in' } }
        : undefined
    );
    const id = await create(client, blogPost(channel, 'No session'));
    const warnings = () =>
      networks.deliveries.filter(({ body }) => body.type === 'channel.reconnect_needed' && body.integrationId === channel);
    const [warning] = await until('the warning', () => warnings().length && warnings());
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
    expect((await connectBlog(client, BLOG, {}, { refresh: channel })).status).toBe(409);

    const upAt = Date.now();
    isDown = false;
    // longer than the wait before the next attempt
    await sleep(35_000);
    release();
    expect(warnings().filter(({ at }) => at >= upAt)).toEqual([]);
    expect((await until('post.failed', () => eventOf('post.failed', 'postId', id))).body.errorCode).toBe('channel_reconnect_needed');

    // the next time is another warning
    await prisma.integration.update({ where: { id: channel }, data: { refreshNeeded: true } });
    const [second] = await until('another warning', () => {
      const later = warnings().filter(({ at }) => at >= upAt);
      return later.length && later;
    });
    expect(second.body.id).not.toBe(warning.body.id);
    expect(second.body.version).toBeGreaterThan(warning.body.version);
  });
});

// The posts of our own organizations, that go out with the code of upstream
describe('the change of version', () => {
  it('finishes once what the other version left half done, forwards and back', () => versions, 600_000);
});
