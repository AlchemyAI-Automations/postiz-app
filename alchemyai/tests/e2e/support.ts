import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { FakeNetworks, FakeRequest, secrets } from './fake.networks';

export const API = '/public/v1';
export const BACKEND = 'http://127.0.0.1:3000';
export const REDIRECT = 'https://creatia.fake.test/postiz/callback?from=wizard';
export const STATE = 'state-that-creatia-made-up';
export const SUPER_KEY = 'key-of-the-super-admin-organization';
export const NORMAL_KEY = 'key-of-a-normal-organization';
export const CLIENT_KEY = 'key-of-a-client-organization';

export const prisma = new PrismaClient();
export const networks = new FakeNetworks();

// No answer may ever carry one of these
const forbidden = [
  ...Object.values(secrets),
  Buffer.from(`editor:${secrets.blogPassword}`).toString('base64'),
  SUPER_KEY,
  CLIENT_KEY,
  'fake-facebook-secret',
  'fake-telegram-token',
  'fake-dub-token',
  'fake-events-secret',
];
export const assertNoSecrets = (where: string, text: string) => {
  for (const secret of forbidden) {
    if (text.includes(secret)) {
      throw new Error(`${where} shows a secret: ${secret.slice(0, 12)}...`);
    }
  }
};

export type Reply = { status: number; body: any };
type Options = {
  org?: string;
  key?: string;
  body?: unknown;
  form?: FormData;
};

export async function call(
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

export const sleep = (ms: number) =>
  new Promise((done) => setTimeout(done, ms));

export async function until<T>(
  what: string,
  check: () => Promise<T | undefined | null | false> | T | undefined | null | false,
  seconds = 90
): Promise<T> {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const found = await check();
    if (found) {
      return found;
    }
    await sleep(200);
  }
  throw new Error(`Waited ${seconds} s for: ${what}`);
}

export const inSeconds = (seconds: number) =>
  new Date(Date.now() + seconds * 1000).toISOString();

export const makePost = (
  integration: string,
  text: string,
  settings: object,
  over: object = {},
  image: unknown[] = []
) => ({
  type: 'now',
  date: inSeconds(0),
  shortLink: false,
  tags: [] as { value: string; label: string }[],
  posts: [
    {
      integration: { id: integration },
      value: [{ content: `<p>${text}</p>`, image }],
      settings,
    },
  ],
  ...over,
});

export const blogPost = (integration: string, title: string, over?: object) =>
  makePost(integration, title, { title, type: 'posts' }, over);

export const create = async (org: string, body: object): Promise<string> => {
  const reply = await call('POST', `${API}/posts`, { org, body });
  if (reply.status !== 201) {
    throw new Error(`The post was not created: ${JSON.stringify(reply)}`);
  }
  return reply.body[0].postId;
};

export const getPost = async (id: string, org: string) =>
  (await call('GET', `${API}/posts/${id}`, { org })).body;

export const inState = (id: string, state: string, org: string, seconds?: number) =>
  until(
    `post ${id} in ${state}`,
    async () => {
      const post = await getPost(id, org);
      return post.state === state && post;
    },
    seconds
  );

export const published = (host: string, title: string) =>
  networks
    .to(host, 'POST', '/wp-json/wp/v2/posts')
    .filter(({ raw }) => JSON.parse(raw).title === title);

export const eventOf = (type: string, field: string, value: string) =>
  networks.deliveries.find(
    ({ body }) => body.type === type && body[field] === value
  );

export const newOrganization = async (externalId: string): Promise<string> => {
  const reply = await call('POST', `${API}/organizations`, {
    body: { name: externalId, externalId },
  });
  if (reply.status !== 200) {
    throw new Error(`No organization: ${JSON.stringify(reply)}`);
  }
  return reply.body.id;
};

export const connectBlog = (org: string, host: string, over: object = {}, extra: object = {}) =>
  call('POST', `${API}/integrations/connect-fields`, {
    org,
    body: {
      integration: 'wordpress',
      fields: {
        domain: `https://${host}`,
        username: 'editor',
        password: secrets.blogPassword,
        ...over,
      },
      timezone: -360,
      ...extra,
    },
  });

export const authorize = (org: string, over: object = {}) =>
  call('POST', `${API}/integrations/authorize`, {
    org,
    body: {
      integration: 'facebook',
      redirectUrl: REDIRECT,
      state: STATE,
      ...over,
    },
  });

export const stateOf = (url: string) => new URL(url).searchParams.get('state')!;

export const callback = (
  state: string,
  params: object = { code: 'ok' },
  network = 'facebook'
) =>
  call('POST', `/integrations/social-connect/${network}`, {
    key: '',
    body: { state, timezone: '-360', ...params },
  });

// What the callback page does when the platform sends the person back
export async function comeBack(
  url: string,
  params?: object,
  network?: string
): Promise<Record<string, string>> {
  const { status, body } = await callback(stateOf(url), params, network);
  if (status !== 201 || !body.platformRedirect) {
    throw new Error(`Not sent back: ${status} ${JSON.stringify(body)}`);
  }
  return Object.fromEntries(new URL(body.platformRedirect).searchParams);
}

// What Creatia does with the answer, after looking at the session of the person
export const confirm = (org: string, id: string, state = STATE) =>
  call('POST', `${API}/integrations/${id}/confirm`, { org, body: { state } });

// A channel of one of the networks that publish today, as if it was connected
export const insertChannel = (
  organizationId: string,
  providerIdentifier: string,
  token: string,
  over: object = {}
) =>
  prisma.integration.create({
    data: {
      organizationId,
      providerIdentifier,
      token,
      internalId: `${providerIdentifier}-${organizationId}`,
      rootInternalId: `root-${organizationId}`,
      name: providerIdentifier,
      profile: providerIdentifier,
      type: 'social',
      tokenExpiration: new Date(Date.now() + 40 * 24 * 3600 * 1000),
      ...over,
    },
  });

// A transaction of our own on the database, to stop the servers in the middle
export async function holding<T>(
  lock: string,
  values: unknown[],
  run: (release: () => Promise<void>) => Promise<T>
) {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  let isHeld = true;
  const release = async () => {
    if (isHeld) {
      isHeld = false;
      await client.query('commit');
    }
  };
  try {
    await client.query('begin');
    await client.query(lock, values);
    return await run(release);
  } finally {
    await release();
    await client.end();
  }
}

// The two servers of an instance (alchemyai/verify/env.sh). Whatever they were
// doing when they stop is lost, like in a crash
type Part = 'backend' | 'orchestrator';
export const stop = (name: string, part: Part) =>
  process.kill(Number(readFileSync(`/tmp/${name}-${part}.pid`, 'utf8')), 'SIGKILL');

export async function start(name: string, part: Part, port: number) {
  const child = spawn('bash', [`/tmp/${name}-${part}.sh`], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  writeFileSync(`/tmp/${name}-${part}.pid`, String(child.pid));
  await until(
    `${name} ${part}`,
    () =>
      fetch(`http://127.0.0.1:${port}/${part === 'backend' ? '' : 'health/status'}`)
        .then(({ ok }) => ok)
        .catch(() => false),
    120
  );
}

export async function withoutWorker(run: () => Promise<void>) {
  stop('platform', 'orchestrator');
  try {
    await run();
  } finally {
    await start('platform', 'orchestrator', 3002);
  }
}

export async function seedOrganizations() {
  const owner = (email: string, isSuperAdmin: boolean) => ({
    create: {
      role: 'SUPERADMIN' as const,
      user: {
        create: {
          email,
          providerName: 'LOCAL' as const,
          timezone: 0,
          isSuperAdmin,
        },
      },
    },
  });
  if (await prisma.organization.count({ where: { id: 'super' } })) {
    return;
  }
  await prisma.organization.create({
    data: { id: 'super', name: 'AlchemyAI', apiKey: SUPER_KEY, users: owner('super@fake.test', true) },
  });
  await prisma.organization.create({
    data: { id: 'normal', name: 'Made in the panel', apiKey: NORMAL_KEY, users: owner('normal@fake.test', false) },
  });
}

export const setUp = async () => {
  await networks.start();
  await seedOrganizations();
};
export const tearDown = async () => {
  await networks.stop();
  await prisma.$disconnect();
};
export type { FakeRequest };
