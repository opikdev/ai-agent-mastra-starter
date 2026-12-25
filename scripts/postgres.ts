import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { arch, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';

const run = promisify(execFile);
const owner = 'agent_owner';
const ownerPassword = 'agent_owner_dev_password';
const holderName = 'local-postgres-holder';
const setupLockKey = 72_616_394_212;

interface Binaries {
  initdb: string;
  pg_ctl: string;
}

export interface LocalPostgres {
  ownerUrl: string;
  appUrl: string;
  stop: () => Promise<void>;
}

async function loadBinaries(): Promise<Binaries> {
  const os = platform() === 'win32' ? 'windows' : platform();
  const name = `@embedded-postgres/${os}-${arch()}`;
  try {
    const fromWrapper = createRequire(createRequire(import.meta.url).resolve('embedded-postgres'));
    return (await import(pathToFileURL(fromWrapper.resolve(name)).href)) as Binaries;
  } catch (cause) {
    throw new Error(
      `No local Postgres for this machine (${name}). Run pnpm install, or set DATABASE_URL to your own Postgres 18 server.`,
      { cause },
    );
  }
}

function listen(port: number, host: string): Promise<number | undefined> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') done(undefined);
      // This machine has no IPv6.
      else if (error.code === 'EAFNOSUPPORT' || error.code === 'EADDRNOTAVAIL') done(port);
      else fail(error);
    });
    server.listen(port, host, () => {
      const address = server.address();
      server.close(() => done(address && typeof address === 'object' ? address.port : undefined));
    });
  });
}

// Checks each address, because another program can hold a port on only one of them.
export async function isPortFree(port: number): Promise<boolean> {
  for (const host of ['127.0.0.1', '::1', '0.0.0.0', '::']) {
    if ((await listen(port, host)) === undefined) return false;
  }
  return true;
}

async function anyFreePort(): Promise<number> {
  const port = await listen(0, '127.0.0.1');
  if (!port) throw new Error('Could not find a free port');
  return port;
}

function connectionUrl(port: number, database: string, user = owner, password = ownerPassword) {
  return `postgres://${user}:${password}@127.0.0.1:${port}/${database}`;
}

async function connect(url: string, name?: string): Promise<pg.Client> {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: 5000,
    ...(name ? { application_name: name } : {}),
  });
  client.on('error', () => {});
  await client.connect();
  return client;
}

async function createCluster(dir: string, initdb: string) {
  // Its own name, because another run may be creating the same folder.
  const draft = `${dir}.${randomUUID()}`;
  const passwordFile = `${draft}.password`;
  await mkdir(dirname(dir), { recursive: true });
  await writeFile(passwordFile, ownerPassword, { mode: 0o600 });
  try {
    await run(initdb, [
      `--pgdata=${draft}`,
      `--username=${owner}`,
      `--pwfile=${passwordFile}`,
      '--auth=scram-sha-256',
      '--encoding=UTF8',
      '--locale=C',
      '--locale-provider=builtin',
      '--builtin-locale=C.UTF-8',
    ]);
  } finally {
    await rm(passwordFile, { force: true });
  }
  // An interrupted initdb leaves only the draft, so a folder at `dir` is always complete.
  try {
    await rename(draft, dir);
  } catch (error) {
    await rm(draft, { recursive: true, force: true });
    if (!existsSync(dir)) throw error;
  }
}

// A killed run can leave its server up. Its port is the fourth line of postmaster.pid.
async function findRunning(dir: string): Promise<number | undefined> {
  const pidFile = join(dir, 'postmaster.pid');
  const port = Number((await readFile(pidFile, 'utf8').catch(() => '')).split('\n')[3]);
  if (!port) return undefined;
  try {
    const client = await connect(connectionUrl(port, 'postgres'));
    try {
      const { rows } = await client.query<{ dir: string }>(
        "select current_setting('data_directory') as dir",
      );
      return rows[0] && (await realpath(rows[0].dir)) === (await realpath(dir)) ? port : undefined;
    } finally {
      await client.end();
    }
  } catch {
    return undefined;
  }
}

async function startServer(dir: string, pgCtl: string, durable: boolean): Promise<number> {
  const port = await anyFreePort();
  const settings = [
    `-p ${port}`,
    '-c listen_addresses=127.0.0.1',
    '-c unix_socket_directories=',
    ...(durable ? [] : ['-c fsync=off', '-c synchronous_commit=off', '-c full_page_writes=off']),
  ];
  const log = `${dir}.log`;
  try {
    await run(pgCtl, ['start', '-D', dir, '-l', log, '-w', '-t', '60', '-o', settings.join(' ')]);
  } catch (cause) {
    throw new Error(`Local Postgres didn't start. See ${log}`, { cause });
  }
  return port;
}

async function findOrStart(dir: string, pgCtl: string, durable: boolean): Promise<number> {
  const running = await findRunning(dir);
  if (running) return running;
  try {
    return await startServer(dir, pgCtl, durable);
  } catch (error) {
    // Another run may have started it first, so give that one time to answer.
    for (let attempt = 0; attempt < 50 && existsSync(join(dir, 'postmaster.pid')); attempt += 1) {
      const port = await findRunning(dir);
      if (port) return port;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw error;
  }
}

async function prepareDatabase(holder: pg.Client, ownerUrl: string) {
  // One run at a time, because two can't create the same database or role.
  await holder.query('select pg_advisory_lock($1)', [setupLockKey]);
  const { rowCount } = await holder.query("select from pg_database where datname = 'agent'");
  if (!rowCount) await holder.query('create database agent');
  const setup = await connect(ownerUrl);
  try {
    await setup.query(await readFile('docker/postgres/init.sql', 'utf8'));
  } finally {
    await setup.end();
  }
  await holder.query('select pg_advisory_unlock($1)', [setupLockKey]);
}

export async function startPostgres(
  folder: string,
  { durable = true }: { durable?: boolean } = {},
): Promise<LocalPostgres> {
  const dir = resolve(folder);
  const { initdb, pg_ctl: pgCtl } = await loadBinaries();
  if (!existsSync(dir)) await createCluster(dir, initdb);
  const port = await findOrStart(dir, pgCtl, durable);

  // Stays connected, so another run in the same folder can tell the server is in use.
  const holder = await connect(connectionUrl(port, 'postgres'), holderName);
  const stop = async () => {
    const { rowCount: others } = await holder.query(
      'select from pg_stat_activity where application_name = $1 and pid <> pg_backend_pid()',
      [holderName],
    );
    await holder.end();
    if (!others) await run(pgCtl, ['stop', '-D', dir, '-m', 'fast', '-w']);
  };

  const ownerUrl = connectionUrl(port, 'agent');
  try {
    await prepareDatabase(holder, ownerUrl);
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    ownerUrl,
    appUrl: connectionUrl(port, 'agent', 'agent_app', 'agent_app_dev_password'),
    stop,
  };
}
