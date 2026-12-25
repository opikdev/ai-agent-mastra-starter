import { execFile, execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type FakeAnthropic, startFakeAnthropic } from '../fake-anthropic.ts';
import { readSse } from '../helpers.ts';

const port = process.env.E2E_PORT ?? '3300';
const anthropicPort = 4320;
const otlpPort = 4321;
const agentUrl = `http://127.0.0.1:${port}`;
const token = 'e2e-dev-token-0123';
const composeEnv = {
  ...process.env,
  PORT: port,
  DEV_TOKEN: token,
  POSTGRES_PORT: process.env.E2E_DB_PORT ?? '5632',
  ANTHROPIC_API_KEY: 'e2e-key',
  ANTHROPIC_BASE_URL: `http://host.docker.internal:${anthropicPort}/v1`,
  OTEL_EXPORTER_OTLP_ENDPOINT: `http://host.docker.internal:${otlpPort}`,
  SHUTDOWN_DRAIN_SECONDS: '1',
  SHUTDOWN_TIMEOUT_SECONDS: '5',
  COMPOSE_PROJECT_NAME: 'ai-agent-mastra-starter-e2e',
};

function compose(...args: string[]): string {
  return execFileSync('docker', ['compose', ...args], {
    env: composeEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const run = promisify(execFile);

/** Doesn't block, so the fake model in this process keeps answering during a restart. */
async function composeAsync(...args: string[]) {
  await run('docker', ['compose', ...args], { env: composeEnv });
}

async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out after ${timeoutMs} ms`);
}

let anthropic: FakeAnthropic;
let collector: Server;
let traces = '';

function agent(path: string, init: RequestInit = {}) {
  return fetch(`${agentUrl}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
}

const ready = async () =>
  (await fetch(`${agentUrl}/readyz`).catch(() => undefined))?.status === 200;

async function newThread(): Promise<string> {
  const response = await agent('/v1/threads', { method: 'POST', body: '{}' });
  return ((await response.json()) as { id: string }).id;
}

const send = (threadId: string, content: string) =>
  agent(`/v1/threads/${threadId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content }),
  }).then(readSse);

beforeAll(async () => {
  anthropic = await startFakeAnthropic([], { host: '0.0.0.0', port: anthropicPort });
  collector = createServer((request, response) => {
    request.on('data', (chunk: Buffer) => {
      if (request.url === '/v1/traces') traces += chunk.toString();
    });
    request.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end('{}');
    });
  });
  await new Promise<void>((resolve) => collector.listen(otlpPort, '0.0.0.0', resolve));

  compose('down', '--volumes', '--remove-orphans');
  compose('up', '--build', '--detach', '--wait', 'agent');
});

afterAll(async () => {
  compose('down', '--volumes', '--remove-orphans');
  await anthropic.close();
  await new Promise((resolve) => collector.close(resolve));
});

describe('the running stack', () => {
  it('is ready after one command, as a non-root user', async () => {
    expect((await fetch(`${agentUrl}/readyz`)).status).toBe(200);
    expect(JSON.parse(compose('ps', 'agent', '--format', 'json').trim()).Health).toBe('healthy');
    expect(compose('exec', '-T', 'agent', 'id', '-u').trim()).not.toBe('0');
  });

  it('passes no empty variables when the host leaves them unset', () => {
    const { OTEL_EXPORTER_OTLP_ENDPOINT: _, ANTHROPIC_BASE_URL: __, ...bare } = composeEnv;
    const config = JSON.parse(
      execFileSync('docker', ['compose', 'config', '--format', 'json'], {
        env: bare,
        encoding: 'utf8',
      }),
    );
    const environment = config.services.agent.environment as Record<string, string | null>;
    expect(Object.entries(environment).filter(([, value]) => value === '')).toEqual([]);
    expect(environment.OTEL_EXPORTER_OTLP_ENDPOINT).toBeNull();
  });

  it('serves the API docs', async () => {
    expect((await fetch(`${agentUrl}/docs`)).status).toBe(200);
    expect((await fetch(`${agentUrl}/openapi.json`)).status).toBe(200);
  });

  it('rejects a token it doesn’t know', async () => {
    const response = await fetch(`${agentUrl}/v1/threads`, {
      headers: { Authorization: 'Bearer nope' },
    });
    expect(response.status).toBe(401);
  });

  it('refuses to start in production with DEV_TOKEN set', async () => {
    const start = composeAsync('run', '--rm', '--no-deps', '--env', 'NODE_ENV=production', 'agent');
    await expect(start).rejects.toThrow('DEV_TOKEN: must not be set in production');
  });

  it('creates a note, then deletes it only after approval, even across a restart', async () => {
    const thread = await newThread();
    anthropic.replies.push(
      { tool: { name: 'createNote', input: { title: 'Old' } } },
      { text: 'Saved.' },
    );
    const created = await send(thread, 'Save a note called Old');
    const note = created.find((event) => event.event === 'tool-result')?.data.result;
    expect(note).toMatchObject({ title: 'Old' });

    anthropic.replies.push({ tool: { name: 'deleteNote', input: { id: note.id } } });
    const paused = await send(thread, 'Delete Old');
    const approval = paused.find((event) => event.event === 'approval-required')?.data;
    expect(approval).toMatchObject({ toolName: 'deleteNote' });

    compose('restart', 'agent');
    await waitFor(ready);

    anthropic.replies.push({ text: 'Deleted.' });
    const resumed = await readSse(
      await agent(`/v1/runs/${approval.runId}/approval`, {
        method: 'POST',
        body: JSON.stringify({ toolCallId: approval.toolCallId, approved: true }),
      }),
    );
    expect(resumed.find((event) => event.event === 'tool-result')?.data.result).toEqual({
      deleted: note.id,
    });
    expect(resumed.at(-1)?.data).toMatchObject({ status: 'completed' });
  });

  it('lets a run finish during a restart, and aborts one that outlasts the timeout', async () => {
    const [quick, slow] = [await newThread(), await newThread()];
    const before = anthropic.requests.length;
    anthropic.delayMs = 2_000;
    const quickReply = send(quick, 'Say hi');
    await waitFor(() => anthropic.requests.length > before);
    anthropic.delayMs = 20_000;
    const slowReply = send(slow, 'Write me a long story');
    await waitFor(() => anthropic.requests.length > before + 1);

    const restarted = composeAsync('restart', 'agent');
    const [quickEvents, slowEvents] = await Promise.all([quickReply, slowReply]);
    await restarted;
    anthropic.delayMs = 0;
    expect(quickEvents.at(-1)?.data).toMatchObject({ status: 'completed' });
    expect(slowEvents.find((event) => event.event === 'error')?.data.detail).toContain('shut down');
    expect(slowEvents.at(-1)?.data).toMatchObject({ status: 'aborted', reason: 'shutdown' });

    await waitFor(ready);
    anthropic.replies.push({ text: 'Back again.' });
    expect((await send(slow, 'Are you there?')).at(-1)?.data).toMatchObject({
      status: 'completed',
    });
  });

  it('checks messages with the guardrail model', () => {
    expect(anthropic.guardRequests.length).toBeGreaterThan(0);
    expect(anthropic.guardRequests[0]?.model).toBe('claude-haiku-5-5');
  });

  it('exports traces over OTLP without the user’s token', async () => {
    compose('stop', 'agent');
    await waitFor(() => traces.includes('notes-assistant'));
    expect(traces).not.toContain(token);
  });
});
