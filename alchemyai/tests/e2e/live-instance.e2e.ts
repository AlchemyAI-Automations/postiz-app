// The instance that is live today, on the day of the deploy: a database made by
// origin/main, an organization that nobody created through the platform API and
// none of the new variables. One instance runs origin/main and the other one
// this branch, over the same data. Everything that leaves them has to be equal.
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { sign } from 'jsonwebtoken';
import { FakeNetworks, FakeRequest } from './fake.networks';
import { inSeconds, makePost, sleep, until } from './support';

const networks = new FakeNetworks();
const instances = {
  base: { port: 3200, db: 'live_base' },
  head: { port: 3100, db: 'live_head' },
} as const;
type Name = keyof typeof instances;
const names = Object.keys(instances) as Name[];
const clients = {} as Record<Name, Client>;

const query = async (name: Name, sql: string, values: unknown[] = []) =>
  (await clients[name].query(sql, values)).rows;

const api = async (name: Name, method: string, path: string, body?: object) => {
  const isPanel = !path.startsWith('/public');
  const response = await fetch(`http://127.0.0.1:${instances[name].port}${path}`, {
    method,
    headers: {
      ...(isPanel
        ? { auth: sign({ id: 'user' }, process.env.JWT_SECRET!) }
        : { Authorization: 'live-key' }),
      'Content-Type': 'application/json',
    },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text && JSON.parse(text) };
};

const create = async (name: Name, body: object): Promise<string> => {
  const reply = await api(name, 'POST', '/public/v1/posts', body);
  if (reply.status !== 201) {
    throw new Error(`${name}: ${JSON.stringify(reply)}`);
  }
  return reply.body[0].postId;
};

const finished = (name: Name, ids: string[]) =>
  until(
    `the posts of ${name}`,
    async () =>
      (await query(name, `select id from "Post" where id = any($1) and state in ('PUBLISHED', 'ERROR')`, [ids])).length === ids.length,
    140
  );

const image = (id: string, file: string) => ({ id, path: `https://media.fake.test/${file}.png` });

// What each instance did, without what is different by chance: the name of the
// instance, the ids, the dates and the numbers that the fake networks give
const normalize = (name: Name, value: unknown) =>
  JSON.stringify(value)
    .replace(new RegExp(`(?<![a-z])${name}(?![a-z])`, 'g'), 'INSTANCE')
    .replace(/\bc[a-z0-9]{24}\b/g, 'ID')
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'DATE')
    .replace(/((?:_|%3A|share:|status\/|p\/|comment:|tweet_id\\*":\\*"|"(?:id|releaseId)\\*":\\*"))\d+/g, '$1N');

const ownRequests = (name: Name) =>
  networks.requests.filter(
    (request) =>
      request.path.includes(name) ||
      request.query.get('access_token')?.startsWith(name) ||
      String(request.headers.authorization).includes(name) ||
      request.raw.includes(`${name}-`)
  );

const describeRequest = ({ host, method, path, query: params, raw }: FakeRequest) => ({
  request: `${method} ${host}${path}`,
  params: Object.fromEntries([...params].filter(([key]) => key !== 'creation_id')),
  body: raw && raw.startsWith('{') ? JSON.parse(raw) : raw,
});

// What the servers of an instance ask the database, one line per statement and
// without what is different by chance
const statements = (name: Name, part: string) =>
  readFileSync('/var/log/postgresql/postgresql-15-main.log', 'utf8')
    .split('\n')
    .map((line) => /^([^|]*)\|([^|]*)\|LOG: {2}(?:execute [^:]+|statement): (.*)$/.exec(line))
    .filter((match) => match?.[1] === part && match[2] === instances[name].db)
    .map((match) =>
      match![3]
        .replace(/\$\d+/g, '$')
        .replace(/\(\$(?:,\$)+\)/g, '($)')
        .replaceAll('"public".', '')
    );

// The only statements that may be different from origin/main in the servers that
// publish, and why. `base` is the one that it takes the place of. Everything
// else has to be the same, the same number of times.
const exceptions: { reason: string; head: RegExp; base?: RegExp }[] = [
  {
    reason: 'finding 1: the post of a webhook is looked up in its organization, channel and state',
    head: /^SELECT .* FROM "Post" WHERE \("Post"."organizationId" = \$ AND "Post"."integrationId" = \$ AND "Post"."state" = .* AND "Post"."(id|releaseId)" = \$/,
    base: /^SELECT .* FROM "Post" WHERE \("Post"."(id|releaseId)" = \$ .*"Post"."deletedAt" IS NULL AND "Post"."parentPostId" IS NULL\)/,
  },
  {
    reason: 'finding 2: the file of a media id is looked up in the organization of the post',
    head: /^SELECT .* FROM "Media" WHERE .*"Media"."organizationId" = \$/,
    base: /^SELECT .* FROM "Media" WHERE \(?"Media"."id" (=|IN) /,
  },
  {
    reason: 'finding 7: the channels of a webhook come with their organization, to leave out a foreign one',
    head: /^SELECT "Integration"."id", "Integration"."picture", "Integration"."name", "Integration"."organizationId" FROM "Integration"/,
    base: /^SELECT "Integration"."id", "Integration"."picture", "Integration"."name" FROM "Integration"/,
  },
  {
    reason: 'the search of missing posts leaves out the ones of Creatia, that have their own recovery',
    head: /^SELECT "Post"."id", "Post"."organizationId", .* FROM "Post" LEFT JOIN .*"PlatformOrganization"/,
    base: /^SELECT "Post"."id", "Post"."organizationId", .* FROM "Post" LEFT JOIN .*"Integration"/,
  },
  {
    reason: 'platform.cycle.ts asks once a minute if there is any client of Creatia',
    head: /^SELECT "PlatformOrganization"."organizationId" FROM "PlatformOrganization" WHERE 1=1 /,
  },
];

const difference = (one: string[], other: string[]) => {
  const left = [...other];
  return one.filter((statement) => {
    const index = left.indexOf(statement);
    if (index >= 0) {
      left.splice(index, 1);
    }
    return index < 0;
  });
};

beforeAll(async () => {
  await networks.start();
  for (const name of names) {
    clients[name] = new Client({ connectionString: process.env.DATABASE_URL!.replace(/[^/]+$/, instances[name].db) });
    await clients[name].connect();
  }
});
afterAll(async () => {
  await networks.stop();
  for (const name of names) {
    await clients[name].end();
  }
});

it('publishes, fails, moves and warns exactly like origin/main', async () => {
  const text = (name: Name, what: string) => `${name}- ${what}`;
  const run = async (name: Name) => {
    // X and LinkedIn with their comments, the two of Meta with pictures
    const thread = (channel: string, what: string, settings = {}) => {
      const body = makePost(channel, text(name, what), settings, { tags: [{ value: 'News', label: 'News' }] });
      body.posts[0].value.push({ content: `<p>${text(name, 'comment')}</p>`, image: [] });
      return body;
    };
    const ids = [
      await create(name, thread('x', 'tweet', { who_can_reply_post: 'everyone' })),
      await create(name, thread('linkedin', 'share')),
      await create(name, makePost('facebook', text(name, 'album'), { post_type: 'post' }, {}, [image('media-1', 'own'), image('media-2', 'other')])),
      await create(name, makePost('facebook', text(name, 'story'), { post_type: 'story' }, {}, [image('media-1', 'own')])),
      await create(name, makePost('instagram', text(name, 'photo'), { post_type: 'post' }, {}, [image('media-1', 'own')])),
      await create(name, makePost('facebook', text(name, 'REJECTED'), { post_type: 'post' })),
    ];
    // the one that was scheduled before the deploy goes out now, from the panel
    const moved = await api(name, 'PUT', '/posts/scheduled/date', { date: inSeconds(5), action: 'schedule' });
    expect([name, moved.status]).toEqual([name, 200]);
    ids.push('scheduled');
    // Temporal takes a moment to list a new workflow, and until then nothing
    // can stop it: what a person does right away would depend on chance
    const listed = () => sleep(2500);
    // moved twice before it is due
    const late = await create(name, makePost('facebook', text(name, 'moved'), { post_type: 'post' }, { type: 'schedule', date: inSeconds(3600) }));
    const gone = await create(name, makePost('facebook', text(name, 'deleted'), { post_type: 'post' }, { type: 'schedule', date: inSeconds(12) }));
    await listed();
    await api(name, 'PUT', `/posts/${late}/date`, { date: inSeconds(1800), action: 'schedule' });
    await listed();
    await api(name, 'PUT', `/posts/${late}/date`, { date: inSeconds(6), action: 'schedule' });
    ids.push(late);
    // deleted, a draft and one for later: these never go out
    await api(name, 'DELETE', `/public/v1/posts/${gone}`);
    await create(name, makePost('facebook', text(name, 'draft'), { post_type: 'post' }, { type: 'draft' }));
    await finished(name, ids);

    // at the end, because it leaves the channel disconnected
    const expired = await create(name, makePost('instagram', text(name, 'EXPIRED'), { post_type: 'post' }, {}, [image('media-1', 'own')]));
    await finished(name, [expired]);
    await sleep(4000);
  };

  networks.on(({ raw, query: params, path }) =>
    raw.includes('REJECTED') && path.endsWith('/feed')
      ? { status: 400, body: { error: { message: '(#200) no', code: 200 } } }
      : params.get('caption')?.includes('EXPIRED')
      ? { status: 400, body: { error: { message: 'REVOKED_ACCESS_TOKEN', code: 190 } } }
      : undefined
  );
  await Promise.all(names.map(run));

  const transcript = async (name: Name) => ({
    // each post goes its own way, so the order between them is chance
    requests: ownRequests(name)
      .map((request) => normalize(name, describeRequest(request)))
      .sort(),
    posts: (
      await query(name, `select "integrationId", content, state, "releaseURL", "releaseId", settings, image, "intervalInDays", "deletedAt" is not null as deleted,
        case when error like '{%' then error::json->'cause'->>'type' || ': ' || coalesce(error::json->'cause'->'failure'->>'message', '') else error end as error
        from "Post"`)
    )
      .map((row) => normalize(name, row))
      .sort(),
    channels: (
      await query(name, `select id, "internalId", "providerIdentifier", token, "refreshToken", disabled, "refreshNeeded", "inBetweenSteps", "deletedAt" from "Integration" order by id`)
    ).map((row) => normalize(name, row)),
    notifications: (await query(name, `select content from "Notifications"`)).map((row) => normalize(name, row)).sort(),
    webhooks: networks
      .to('hooks.fake.test', 'POST', `/${name}`)
      .map(({ raw }) => normalize(name, JSON.parse(raw)))
      .sort(),
    list: normalize(name, (await api(name, 'GET', '/public/v1/integrations')).body.map(({ refreshNeeded, inBetweenSteps, tokenExpiration, ...channel }: any) => channel)),
  });
  const base = await transcript('base');
  const head = await transcript('head');
  expect(head).toEqual(base);

  // and it is not equal because nothing happened
  const count = (what: string) => base.requests.filter((request) => request.includes(what)).length;
  expect({
    tweets: count('POST api.x.com/2/tweets'),
    shares: count('POST api.linkedin.com/rest/posts'),
    comments: count('POST api.linkedin.com/rest/socialActions'),
    feed: count('INSTANCE-page/feed'),
    stories: count('/photo_stories'),
    instagram: count('/media_publish'),
  }).toEqual({ tweets: 2, shares: 1, comments: 1, feed: 4, stories: 1, instagram: 1 });
  // seven posts, four of them of the page
  expect(base.webhooks.length).toBe(11);
  expect(base.posts.filter((post) => post.includes('"state":"PUBLISHED"')).length).toBeGreaterThanOrEqual(8);
  expect(base.channels.filter((channel) => channel.includes('"refreshNeeded":true'))).toHaveLength(1);
});

it('asks the database for the same as origin/main while it publishes', async () => {
  const base = statements('base', 'orchestrator');
  const head = statements('head', 'orchestrator');
  // the ones that publishing cannot do without are there
  for (const statement of [/^UPDATE "Post" SET "state" = .*"releaseURL"/, /^INSERT INTO "Errors"/, /^INSERT INTO "Notifications"/, /^UPDATE "Integration" SET "refreshNeeded"/]) {
    expect([String(statement), base.some((line) => statement.test(line))]).toEqual([String(statement), true]);
  }

  const onlyHead = difference(head, base);
  const onlyBase = difference(base, head);
  expect({
    head: onlyHead.filter((line) => !exceptions.some((exception) => exception.head.test(line))),
    base: onlyBase.filter((line) => !exceptions.some((exception) => exception.base?.test(line))),
  }).toEqual({ head: [], base: [] });
  // one for one: an exception is another way to ask, not one more question
  for (const { reason, head: pattern, base: replaced } of exceptions) {
    const count = onlyHead.filter((line) => pattern.test(line)).length;
    expect([reason, count > 0]).toEqual([reason, true]);
    if (replaced) {
      expect([reason, count]).toEqual([reason, onlyBase.filter((line) => replaced.test(line)).length]);
    }
  }
});

it('writes nothing of the platform', async () => {
  expect(await query('head', `select (select count(*) from "PlatformEvent")::int as events, (select count(*) from "PlatformOrganization")::int as organizations, (select count(*) from "PlatformPublication")::int as publications`)).toEqual([
    { events: 0, organizations: 0, publications: 0 },
  ]);
  expect(networks.to('creatia.fake.test')).toEqual([]);
});

it('says that the platform is not configured, and nothing else changes', async () => {
  const { status, body } = await api('head', 'POST', '/public/v1/integrations/authorize', {
    integration: 'facebook',
    redirectUrl: 'https://creatia.fake.test/',
    state: 'state-that-creatia-made-up',
  });
  expect([status, body.code]).toEqual([400, 'redirect_not_allowed']);
});
