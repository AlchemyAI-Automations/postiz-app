// The posts of our own organizations when the version changes under them: what
// one version left asleep, preparing or half way of publishing, the other one
// finishes, once. The same Temporal and the same database, as in the live
// instance: origin/main and then this branch (the deploy), and the other way
// around (a rollback). Run by publishing.e2e.ts, that waits for other things.
import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import { inSeconds, makePost, networks, start, stop, until } from './support';

const image = [{ id: 'media-1', path: 'https://media.fake.test/own.png' }];

export const changeVersion = async (name: 'upgrade' | 'rollback', from: string, to: string, port: number) => {
  const client = new Client({ connectionString: process.env.DATABASE_URL!.replace(/[^/]+$/, name) });
  await client.connect();
  const create = async (channel: string, what: string, settings: object, over = {}, media: unknown[] = []) => {
    const response = await fetch(`http://127.0.0.1:${port}/public/v1/posts`, {
      method: 'POST',
      headers: { Authorization: 'live-key', 'Content-Type': 'application/json' },
      body: JSON.stringify(makePost(channel, `${name} ${what}`, settings, over, media)),
    });
    const body = await response.json();
    if (response.status !== 201) {
      throw new Error(JSON.stringify(body));
    }
    return body[0].postId as string;
  };
  // what each network was asked to publish
  const published = () => ({
    asleep: networks.to('graph.facebook.com', 'POST', `/${name}-page/feed`).filter(({ raw }) => raw.includes(`${name} asleep`)).length,
    moved: networks.to('graph.facebook.com', 'POST', `/${name}-page/feed`).filter(({ raw }) => raw.includes(`${name} moved`)).length,
    preparing: networks.to('graph.facebook.com', 'POST', `/${name}-ig/media_publish`).length,
    x: networks.to('api.x.com', 'POST', '/2/tweets').filter(({ raw }) => raw.includes(`${name} half way`)).length,
    linkedin: networks.to('api.linkedin.com', 'POST', '/rest/posts').filter(({ raw }) => raw.includes(`${name} half way`)).length,
  });

  // X and LinkedIn: prepared, and waiting to publish
  const ids = [
    await create('x', 'half way', { who_can_reply_post: 'everyone' }),
    await create('linkedin', 'half way', {}),
  ];
  await new Promise((done) => setTimeout(done, 6000));
  // Instagram never answers to the picture before the crash
  let isDown = false;
  const release = networks.on(async ({ path }) => {
    if (path.endsWith(`/${name}-ig/media`) && !isDown) {
      await new Promise<void>(() => {}); // for whoever asks now, never
    }
    return undefined;
  });
  ids.push(
    await create('instagram', 'preparing', { post_type: 'post' }, {}, image),
    await create('facebook', 'asleep', { post_type: 'post' }, { type: 'schedule', date: inSeconds(60) })
  );
  const moved = await create('facebook', 'moved', { post_type: 'post' }, { type: 'schedule', date: inSeconds(3600) });
  ids.push(moved);
  await until('Instagram has the picture', () => networks.to('graph.facebook.com', 'POST', `/${name}-ig/media`).length);
  expect(published()).toEqual({ asleep: 0, moved: 0, preparing: 0, x: 0, linkedin: 0 });

  stop(from, 'orchestrator');
  stop(from, 'backend');
  isDown = true;
  release();
  // what the new image does when it starts, and the rollback leaves out
  if (name === 'upgrade') {
    const schema = 'libraries/nestjs-libraries/src/database/prisma/schema.prisma';
    execFileSync('pnpm', ['exec', 'prisma', 'db', 'push', '--skip-generate', '--schema', schema], {
      env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL!.replace(/[^/]+$/, name) },
    });
  }
  await start(to, 'backend', port);
  await start(to, 'orchestrator', port + 2);

  // the date of a post that the other version was waiting for
  const answer = await fetch(`http://127.0.0.1:${port}/public/v1/posts/${moved}/status`, {
    method: 'PUT',
    headers: { Authorization: 'live-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'draft' }),
  });
  expect(answer.status).toBe(200);
  await client.query(`update "Post" set "publishDate" = now() where id = $1`, [moved]);
  await fetch(`http://127.0.0.1:${port}/public/v1/posts/${moved}/status`, {
    method: 'PUT',
    headers: { Authorization: 'live-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'schedule' }),
  });

  await until(
    `the posts of ${name}`,
    async () =>
      (await client.query(`select id from "Post" where id = any($1) and state = 'PUBLISHED'`, [ids])).rowCount === ids.length,
    400
  );
  await new Promise((done) => setTimeout(done, 25_000));
  expect(published()).toEqual({ asleep: 1, moved: 1, preparing: 1, x: 1, linkedin: 1 });
  await client.end();
};
