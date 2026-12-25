import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isPortFree, startPostgres } from '../../scripts/postgres.ts';

async function query(url: string, sql: string) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

// Postgres refuses to run as root, which is the user in the dev container.
describe.skipIf(process.getuid?.() === 0)('local Postgres', () => {
  let folder: string;

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'local-postgres-'));
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('is shared by runs in one folder until the last one stops, and keeps its data', async () => {
    const dir = join(folder, 'postgres');
    const first = await startPostgres(dir, { durable: false });
    await query(first.ownerUrl, 'create table kept (id int)');
    const second = await startPostgres(dir, { durable: false });
    expect(second.ownerUrl).toBe(first.ownerUrl);

    await first.stop();
    expect(await query(second.appUrl, 'select * from kept')).toEqual([]);

    await second.stop();
    await expect(query(first.ownerUrl, 'select 1')).rejects.toThrow(/ECONNREFUSED/);

    const third = await startPostgres(dir, { durable: false });
    try {
      expect(await query(third.appUrl, 'select * from kept')).toEqual([]);
      await expect(query(third.appUrl, 'create table denied (id int)')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await third.stop();
    }
  });

  it('can be started by several runs at once in a new folder', async () => {
    const dir = join(folder, 'together');
    const runs = await Promise.all([1, 2, 3].map(() => startPostgres(dir, { durable: false })));
    expect(new Set(runs.map(({ ownerUrl }) => ownerUrl)).size).toBe(1);
    for (const { stop } of runs) await stop();
    expect((await readdir(folder)).filter((name) => name.startsWith('together')).sort()).toEqual([
      'together',
      'together.log',
    ]);
  });

  it('stops again when preparing the database fails', async () => {
    const dir = join(folder, 'broken');
    const query = vi.spyOn(pg.Client.prototype, 'query');
    query.mockImplementationOnce(() => Promise.reject(new Error('setup failed')) as never);
    try {
      await expect(startPostgres(dir, { durable: false })).rejects.toThrow('setup failed');
    } finally {
      query.mockRestore();
    }
    expect(existsSync(join(dir, 'postmaster.pid'))).toBe(false);
  });
});

describe('isPortFree', () => {
  it('notices a port held on one address only', async () => {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as { port: number };
    expect(await isPortFree(port)).toBe(false);
    await new Promise((done) => server.close(done));
    expect(await isPortFree(port)).toBe(true);
  });
});
