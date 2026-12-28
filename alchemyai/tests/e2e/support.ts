import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { FakeNetworks, secrets } from './fake.networks';

export const API = '/public/v1';
export const BACKEND = 'http://127.0.0.1:3000';
export const REDIRECT = 'https://creatia.fake.test/postiz/callback?from=wizard';
export const STATE = 'state-that-creatia-made-up';
export const SUPER_KEY = 'key-of-the-super-admin-organization';
// the organization of alchemyai/verify/live.seed.sql, made in the panel
export const LIVE_KEY = 'live-key';

export const prisma = new PrismaClient();
export const networks = new FakeNetworks();

// No answer may ever carry one of these
const forbidden = [
  ...Object.values(secrets),
  Buffer.from(`editor:${secrets.blogPassword}`).toString('base64'),
  SUPER_KEY,
  'fake-facebook-secret',
  'fake-dub-token',
];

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
): Promise<{ status: number; body: any }> {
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
  for (const secret of forbidden) {
    if (text.includes(secret)) {
      throw new Error(`${method} ${path} shows a secret: ${secret.slice(0, 12)}...`);
    }
  }
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function until<T>(
  what: string,
  check: () => Promise<T> | T,
  seconds = 120
): Promise<NonNullable<T>> {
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

// The channels of alchemyai/verify/live.seed.sql on the four networks that
// publish today, and what they need to publish a picture
export const settingsOf = {
  facebook: { post_type: 'post' },
  instagram: { post_type: 'post' },
  linkedin: {},
  x: { who_can_reply_post: 'everyone' },
};
export type Network = keyof typeof settingsOf;
export const four = Object.keys(settingsOf) as Network[];
export const accountOn = (network: Network, owner: string) =>
  `${owner}-${{ facebook: 'page', instagram: 'ig', linkedin: 'li', x: 'x' }[network]}`;
export const allowToPublish = (owner: string) =>
  Object.assign(networks.accounts, {
    [`${owner}-fb-token`]: `${owner}-page`,
    [`${owner}-ig-token`]: `${owner}-ig`,
    [`${owner}-li-token`]: `${owner}-li`,
    [`${owner}-x-token`]: `${owner}-x`,
  });

export const OWN_PICTURE = 'https://media.fake.test/own.png';
export const withPicture = (channel: string, network: Network, text: string, over?: object) =>
  makePost(channel, text, settingsOf[network], over, [{ id: 'picture', path: OWN_PICTURE }]);
// What has to be public after it, and nothing else
export const publicationOn = (network: Network, owner: string, text: string) => ({
  network,
  account: accountOn(network, owner),
  text,
  media: [['facebook', 'instagram'].includes(network) ? OWN_PICTURE : 'image/png'],
});

// A channel as if it was connected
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
    body: { integration: 'facebook', redirectUrl: REDIRECT, state: STATE, ...over },
  });

export const stateOf = (url: string) =>
  new URL(url).searchParams.get('state') || new URL(url).searchParams.get('oauth_token')!;

// What the callback page does when the platform sends the person back
export async function comeBack(
  url: string,
  params: object = { code: 'ok' },
  network = 'facebook'
): Promise<Record<string, string>> {
  const { status, body } = await call('POST', `/integrations/social-connect/${network}`, {
    key: '',
    body: { state: stateOf(url), timezone: '-360', ...params },
  });
  if (status !== 201 || !body.platformRedirect) {
    throw new Error(`Not sent back: ${status} ${JSON.stringify(body)}`);
  }
  return Object.fromEntries(new URL(body.platformRedirect).searchParams);
}

// What Creatia does with the answer, after looking at the session of the person
export const confirm = (org: string, id: string, state = STATE) =>
  call('POST', `${API}/integrations/${id}/confirm`, { org, body: { state } });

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
  await until(`${name} ${part}`, () =>
    fetch(`http://127.0.0.1:${port}/${part === 'backend' ? '' : 'health/status'}`)
      .then(({ ok }) => ok)
      .catch(() => false)
  );
}

// Temporal is there and does not answer. What was asked meanwhile it answers
// later, to somebody who is not waiting anymore
export async function whileTemporalHangs(run: () => Promise<void>) {
  const pid = Number(readFileSync('/tmp/temporal.pid', 'utf8'));
  process.kill(pid, 'SIGSTOP');
  try {
    await run();
  } finally {
    process.kill(pid, 'SIGCONT');
  }
}

export const setUp = async () => {
  await networks.start();
  if (!(await prisma.organization.count({ where: { id: 'super' } }))) {
    await prisma.organization.create({
      data: {
        id: 'super',
        name: 'AlchemyAI',
        apiKey: SUPER_KEY,
        users: {
          create: {
            role: 'SUPERADMIN',
            user: {
              create: { email: 'super@fake.test', providerName: 'LOCAL', timezone: 0, isSuperAdmin: true },
            },
          },
        },
      },
    });
  }
};
export const tearDown = async () => {
  await networks.stop();
  await prisma.$disconnect();
};
