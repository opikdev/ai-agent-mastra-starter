import { randomBytes, randomUUID } from 'node:crypto';
import { inject } from 'vitest';
import { createBudget } from '../src/agent/budget.ts';
import { type Assistant, createMastra } from '../src/agent/mastra.ts';
import { createRuns } from '../src/agent/runs.ts';
import { type AppDependencies, createApp } from '../src/app.ts';
import { type Config, loadConfig } from '../src/config.ts';
import { createDb, createPool, type Db } from '../src/db/client.ts';
import { limits as defaultLimits, type Limits, staleRunMs } from '../src/limits.ts';
import { createNotes, type Note, type Notes } from '../src/notes/store.ts';
import { createLogger } from '../src/platform/logger.ts';
import type { Readiness } from '../src/platform/shutdown.ts';
import { type FakeAnthropic, type Reply, startFakeAnthropic } from './fake-anthropic.ts';

// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary response JSON.
export type Json = any;

export type TestResponse = Omit<Response, 'json'> & { json(): Promise<Json> };

export function json(response: Response): Promise<Json> {
  return response.json();
}

export interface SseEvent {
  event: string;
  data: Json;
}

export async function readSse(response: { text(): Promise<string> }): Promise<SseEvent[]> {
  const text = await response.text();
  return text
    .split('\n\n')
    .filter((frame) => frame.trim())
    .map((frame) => {
      const lines = frame.split('\n');
      const event =
        lines
          .find((line) => line.startsWith('event:'))
          ?.slice(6)
          .trim() ?? 'message';
      const data = lines
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n');
      return { event, data: data ? JSON.parse(data) : null };
    });
}

export interface TestUser {
  id: string;
  token: string;
  request: (path: string, init?: RequestInit & { json?: unknown }) => Promise<TestResponse>;
  /** The user's own notes, straight from the database. */
  notes: Notes;
  addNote: (title: string, body?: string) => Promise<Note>;
  createThread: (title?: string) => Promise<{ id: string }>;
  say: (threadId: string, content: string) => Promise<SseEvent[]>;
  decide: (
    runId: string,
    toolCallId: string,
    approved: boolean,
    reason?: string,
  ) => Promise<SseEvent[]>;
}

/** Stands in for the endpoint `AUTH_URL` names. It answers with the user a token belongs to. */
export interface FakeAuth {
  users: Map<string, Record<string, unknown>>;
  requests: Request[];
  /** Status codes for the next requests. 0 drops the connection. */
  failures: number[];
}

export interface TestStack {
  anthropic: FakeAnthropic;
  auth: FakeAuth;
  config: Config;
  /** What this stack's app was built from, to build a second one like it. */
  dependencies: AppDependencies;
  db: Db;
  agent: Assistant;
  app: ReturnType<typeof createApp>;
  logs: string[];
  /** Aborting it is what the shutdown timeout does to the real server's runs. */
  shutdown: AbortController;
  readiness: Readiness;
  signUp: () => TestUser;
  reply: (...replies: Reply[]) => void;
  close: () => Promise<void>;
}

/** A random documentation IPv6 address, so each test client gets its own rate limit. */
export function uniqueIp(): string {
  const groups = randomBytes(12).toString('hex').match(/.{4}/g) as string[];
  return `2001:db8:${groups.join(':')}`;
}

let shared: Promise<FakeAnthropic> | undefined;

/** Mastra caches its Anthropic provider, so every stack in a test file shares one fake. */
export function fakeAnthropic(): Promise<FakeAnthropic> {
  shared ??= startFakeAnthropic().then((fake) => {
    process.env.ANTHROPIC_BASE_URL = fake.url;
    process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';
    return fake;
  });
  return shared;
}

function createFakeAuth(): FakeAuth & { fetch: typeof fetch } {
  const auth: FakeAuth = { users: new Map(), requests: [], failures: [] };
  return Object.assign(auth, {
    fetch: (async (input, init) => {
      const request = new Request(input, init);
      auth.requests.push(request);
      const failure = auth.failures.shift();
      if (failure === 0) throw new TypeError('fetch failed');
      if (failure) return new Response(null, { status: failure });
      const user = auth.users.get(request.headers.get('authorization')?.slice(7) ?? '');
      return user ? Response.json(user) : new Response(null, { status: 401 });
    }) as typeof fetch,
  });
}

export async function startStack(
  env: Record<string, string> = {},
  overrides: Partial<Limits> = {},
): Promise<TestStack> {
  const limits = { ...defaultLimits, ...overrides };
  const anthropic = await fakeAnthropic();
  anthropic.replies.length = 0;
  anthropic.guardScores.length = 0;
  anthropic.delayMs = 0;
  anthropic.guardDelayMs = 0;
  const auth = createFakeAuth();
  const config = loadConfig(
    {
      DATABASE_URL: inject('databaseUrl'),
      AUTH_URL: 'http://auth.test/me',
      GUARDRAIL_MODEL: 'off',
      LOG_LEVEL: 'silent',
      TRUST_PROXY_HOPS: '1',
      ANTHROPIC_API_KEY: 'test-anthropic-key',
      ...env,
    },
    limits,
  );
  const pool = createPool(
    config.DATABASE_URL,
    limits.statementTimeoutMs,
    limits.databaseConnections,
  );
  const db = createDb(pool);
  const logs: string[] = [];
  const logger = createLogger(env.LOG_LEVEL ?? 'debug', {
    write: (line: string) => {
      logs.push(line);
    },
  });
  const { mastra, agent } = createMastra(config, pool, limits);
  const shutdown = new AbortController();
  const readiness: Readiness = { draining: false };
  const budget = createBudget(db, {
    dailyTokens: config.DAILY_TOKEN_BUDGET,
    runTokens: limits.runTokens,
    staleRunMs: staleRunMs(limits),
  });
  const dependencies: AppDependencies = {
    readiness,
    config,
    limits,
    db,
    logger,
    agent,
    budget,
    runs: createRuns(db, budget),
    fetch: auth.fetch,
    shutdownSignal: shutdown.signal,
  };
  const app = createApp(dependencies);

  function signUp(): TestUser {
    const id = `usr_${randomUUID().replaceAll('-', '')}`;
    const token = `token-${randomUUID()}`;
    const ip = uniqueIp();
    auth.users.set(token, { id });
    const notes = createNotes(db, id);
    const request: TestUser['request'] = (path, { json, headers, ...init } = {}) =>
      Promise.resolve(
        app.request(path, {
          ...init,
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Forwarded-For': ip,
            ...(json === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...headers,
          },
          ...(json === undefined ? {} : { body: JSON.stringify(json) }),
        }),
      ) as Promise<TestResponse>;
    return {
      id,
      token,
      request,
      notes,
      addNote: (title, body = '') => notes.create({ title, body }),
      createThread: async (title) =>
        (await request('/v1/threads', { method: 'POST', json: title ? { title } : {} })).json(),
      say: async (threadId, content) =>
        readSse(
          await request(`/v1/threads/${threadId}/messages`, { method: 'POST', json: { content } }),
        ),
      decide: async (runId, toolCallId, approved, reason) =>
        readSse(
          await request(`/v1/runs/${runId}/approval`, {
            method: 'POST',
            json: { toolCallId, approved, ...(reason ? { reason } : {}) },
          }),
        ),
    };
  }

  return {
    anthropic,
    auth,
    config,
    dependencies,
    db,
    agent,
    app,
    logs,
    shutdown,
    readiness,
    signUp,
    reply: (...replies) => {
      anthropic.replies.push(...replies);
    },
    close: async () => {
      await mastra.shutdown();
      await pool.end();
    },
  };
}

export function eventsOf(events: SseEvent[], name: string) {
  return events.filter((event) => event.event === name).map((event) => event.data);
}

/** A run's or a day's usage, as the API reports it. */
export function tokens(
  inputTokens: number,
  outputTokens: number,
  cacheReadInputTokens = 0,
  cacheWriteInputTokens = 0,
) {
  return { inputTokens, outputTokens, cacheReadInputTokens, cacheWriteInputTokens };
}
