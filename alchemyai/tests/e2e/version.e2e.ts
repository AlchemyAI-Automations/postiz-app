// What one version scheduled goes out with the other one, once: origin/main and
// then this branch (the day of the deploy), and the other way around (a
// rollback). The same database and the same Temporal, as in production.
import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import {
  allowToPublish,
  API,
  four,
  inSeconds,
  LIVE_KEY,
  networks,
  publicationOn,
  sleep,
  start,
  stop,
  tearDown,
  until,
  withPicture,
} from './support';

const SCHEMA = 'libraries/nestjs-libraries/src/database/prisma/schema.prisma';

beforeAll(() => networks.start());
afterAll(tearDown);

const changeVersion = async (name: 'upgrade' | 'rollback', from: string, to: string, port: number) => {
  allowToPublish(name);
  const url = process.env.DATABASE_URL!.replace(/[^/]+$/, name);
  const database = new Client({ connectionString: url });
  await database.connect();
  const schedule = async (text: string, seconds: number) => {
    const ids: string[] = [];
    for (const network of four) {
      const response = await fetch(`http://127.0.0.1:${port}${API}/posts`, {
        method: 'POST',
        headers: { Authorization: LIVE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify(withPicture(network, network, text, { type: 'schedule', date: inSeconds(seconds) })),
      });
      const body = await response.json();
      expect([response.status, body]).toEqual([201, body]);
      ids.push(body[0].postId);
    }
    return ids;
  };

  const ids = await schedule(`${name} before`, 60);
  // their workflows read the post and wait for its date
  await until(`the workflows of ${name}`, () =>
    ids.every((id) => {
      try {
        return execFileSync('temporal', ['workflow', 'show', '--namespace', name, '-w', `post_${id}`, '-o', 'json'])
          .toString()
          .includes('EVENT_TYPE_TIMER_STARTED');
      } catch (err) {
        return false;
      }
    })
  );
  expect(networks.published(name)).toEqual([]);

  stop(from, 'orchestrator');
  stop(from, 'backend');
  // what the new image does when it starts, and the rollback leaves out
  if (name === 'upgrade') {
    execFileSync('pnpm', ['exec', 'prisma', 'db', 'push', '--skip-generate', '--schema', SCHEMA], {
      env: { ...process.env, DATABASE_URL: url },
    });
  }
  await start(to, 'backend', port);
  await start(to, 'orchestrator', port + 2);
  ids.push(...(await schedule(`${name} after`, 5)));

  await until(
    `the posts of ${name}`,
    async () =>
      (await database.query(`select id from "Post" where id = any($1) and state = 'PUBLISHED'`, [ids])).rowCount === ids.length,
    240
  );
  await sleep(25_000);
  for (const when of ['before', 'after']) {
    expect(networks.published(`${name} ${when}`)).toEqual(
      four.map((network) => publicationOn(network, name, `${name} ${when}`))
    );
  }
  await database.end();
};

it('what one version scheduled goes out with the other, once, forwards and back', async () => {
  await Promise.all([
    changeVersion('upgrade', 'upgrade-base', 'upgrade-head', 3400),
    changeVersion('rollback', 'rollback-head', 'rollback-base', 3500),
  ]);
}, 480_000);
