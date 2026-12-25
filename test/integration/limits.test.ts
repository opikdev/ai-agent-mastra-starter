import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runs } from '../../src/db/schema.ts';
import { eventsOf, json, startStack, type TestStack, uniqueIp } from '../helpers.ts';

describe('auth', () => {
  let stack: TestStack;
  beforeAll(async () => {
    stack = await startStack();
  });
  afterAll(() => stack.close());

  it.each([
    ['no header', {}],
    ['another scheme', { Authorization: 'Basic abc' }],
    ['an extra part', { Authorization: 'Bearer a b' }],
    ['no token', { Authorization: 'Bearer ' }],
    ['a token nobody knows', { Authorization: 'Bearer nope' }],
    ['a very long token', { Authorization: `Bearer ${'x'.repeat(8193)}` }],
  ])('rejects %s with 401', async (_label, headers) => {
    const response = await stack.app.request('/v1/threads', {
      headers: { 'X-Forwarded-For': uniqueIp(), ...headers },
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer');
    expect((await json(response)).type).toBe('urn:problem:unauthorized');
  });

  it.each(['bearer', 'BEARER', 'Bearer  '])('accepts the scheme written as %j', async (scheme) => {
    const user = stack.signUp();
    const response = await stack.app.request('/v1/threads', {
      headers: { Authorization: `${scheme} ${user.token}`, 'X-Forwarded-For': uniqueIp() },
    });
    expect(response.status).toBe(200);
  });

  it.each([
    ['fails', 500],
    ['can’t be reached', 0],
  ])('fails closed with 503 when AUTH_URL %s', async (_label, failure) => {
    const user = stack.signUp();
    stack.auth.failures.push(failure);
    const response = await user.request('/v1/threads');
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('5');
    expect(stack.logs.join('')).not.toContain(user.token);
  });

  it('asks AUTH_URL about each token once, then caches the answer', async () => {
    const user = stack.signUp();
    const before = stack.auth.requests.length;
    await user.request('/v1/threads');
    await user.request('/v1/threads');
    expect(stack.auth.requests.length).toBe(before + 1);
  });

  it.each([
    ['sub, as OpenID Connect does', (id: string) => ({ sub: id })],
    ['id, as most APIs do', (id: string) => ({ id, email: 'someone@example.com' })],
  ])('reads the user ID from %s', async (_label, answer) => {
    const user = stack.signUp();
    const { id } = await user.createThread('Mine');
    const token = `second-session-${user.token}`;
    stack.auth.users.set(token, answer(user.id));
    const response = await user.request('/v1/threads', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect((await response.json()).data.map((thread: { id: string }) => thread.id)).toEqual([id]);
  });

  it('refuses an answer without a user ID', async () => {
    const user = stack.signUp();
    stack.auth.users.set(user.token, { email: 'someone@example.com' });
    expect((await user.request('/v1/threads')).status).toBe(503);
  });

  it('refuses a token its issuer forbids', async () => {
    const user = stack.signUp();
    stack.auth.failures.push(403);
    expect((await user.request('/v1/threads')).status).toBe(401);
  });

  it('answers health checks without a token', async () => {
    expect(await json(await stack.app.request('/healthz'))).toEqual({ status: 'ok' });
    expect(await json(await stack.app.request('/readyz'))).toEqual({ status: 'ok' });
  });

  it('returns Problem Details for an unknown route', async () => {
    const response = await stack.app.request('/nope');
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
  });
});

describe('DEV_TOKEN', () => {
  const token = 'dev-token-for-tests';
  const as = (value: string) => ({
    headers: { Authorization: `Bearer ${value}`, 'X-Forwarded-For': uniqueIp() },
  });

  it('signs in without AUTH_URL, and nothing else does', async () => {
    const stack = await startStack({ AUTH_URL: '', DEV_TOKEN: token });
    try {
      expect((await stack.app.request('/v1/threads', as(token))).status).toBe(200);
      expect((await stack.app.request('/v1/threads', as(`${token}x`))).status).toBe(401);
      expect(stack.auth.requests).toEqual([]);
    } finally {
      await stack.close();
    }
  });
});

describe('rate limits', () => {
  let stack: TestStack;
  beforeAll(async () => {
    stack = await startStack({}, { agentRequestsPerMinute: 3 });
  });
  afterAll(() => stack.close());

  it('limits agent requests per user per minute, with draft RateLimit headers', async () => {
    const user = stack.signUp();
    const responses = [];
    for (let i = 0; i < 4; i += 1) {
      responses.push(
        await user.request('/v1/threads/thr_00000000000000000000000000000000/messages', {
          method: 'POST',
          json: { content: 'hi' },
        }),
      );
    }
    expect(responses.map((response) => response.status)).toEqual([404, 404, 404, 429]);
    const [first, , , limited] = responses;
    expect(first?.headers.get('ratelimit-policy')).toBe('"global";q=300;w=60, "agent";q=3;w=60');
    expect(first?.headers.get('ratelimit')).toMatch(/^"global";r=\d+;t=\d+, "agent";r=2;t=\d+$/);
    expect(limited?.headers.get('ratelimit')).toMatch(/^"agent";r=0;t=(\d+)$/);
    const reset = limited?.headers.get('ratelimit')?.split('t=')[1];
    expect(limited?.headers.get('retry-after')).toBe(reset);
    expect(first?.headers.has('ratelimit-limit')).toBe(false);
  });

  it('counts IPv6 clients by their /64', async () => {
    const statuses: number[] = [];
    const limited = await startStack({}, { requestsPerMinute: 2 });
    try {
      for (const suffix of ['1', '2', '3']) {
        const response = await limited.app.request('/v1/threads', {
          headers: { 'X-Forwarded-For': `2001:db8:aaaa:bbbb::${suffix}` },
        });
        statuses.push(response.status);
      }
    } finally {
      await limited.close();
    }
    expect(statuses).toEqual([401, 401, 429]);
  });
});

describe('failures', () => {
  let stack: TestStack;
  beforeAll(async () => {
    stack = await startStack();
  });
  afterAll(() => stack.close());

  it('reports a model provider failure as an error event, and logs it without the prompt', async () => {
    const user = stack.signUp();
    const thread = await user.createThread();
    stack.reply({ status: 400, error: 'invalid request' });
    const events = await user.say(thread.id, 'my secret plans');
    expect(eventsOf(events, 'error')[0]).toMatchObject({
      type: 'urn:problem:service-unavailable',
      status: 503,
    });
    expect(eventsOf(events, 'done')[0].status).toBe('failed');
    const failure = stack.logs.find((line) => line.includes('Agent run failed'));
    expect(JSON.parse(failure ?? '{}').err).toMatchObject({ statusCode: 400, isRetryable: false });
    expect(stack.logs.join('')).not.toContain('my secret plans');
    expect(stack.logs.join('')).not.toContain('You are a notes assistant');
    const next = await user.say(thread.id, 'again');
    expect(eventsOf(next, 'done')[0].status).toBe('completed');
  });

  it('tells the model when a note doesn’t exist, instead of failing the run', async () => {
    const user = stack.signUp();
    const thread = await user.createThread();
    stack.reply({ tool: { name: 'getNote', input: { id: 'note_404' } } }, { text: 'Not found.' });
    const events = await user.say(thread.id, 'Open note_404');
    expect(eventsOf(events, 'tool-result')[0].result).toEqual({
      error: 'Note note_404 does not exist. List the notes to find the right ID.',
    });
    expect(eventsOf(events, 'done')[0].status).toBe('completed');
  });
});

describe('timeouts', () => {
  let stack: TestStack;
  beforeAll(async () => {
    stack = await startStack({}, { runTimeoutMs: 300 });
  });
  afterAll(() => stack.close());

  it('stops a run that takes too long', async () => {
    const user = stack.signUp();
    const thread = await user.createThread();
    stack.anthropic.delayMs = 1000;
    const events = await user.say(thread.id, 'hi');
    stack.anthropic.delayMs = 0;
    expect(eventsOf(events, 'error')[0].detail).toContain('0.3 seconds');
    expect(eventsOf(events, 'done')[0]).toMatchObject({ status: 'aborted', reason: 'timeout' });
  });
});

describe('shutdown', () => {
  let stack: TestStack;
  beforeAll(async () => {
    stack = await startStack();
  });
  afterAll(() => stack.close());

  it('ends an open run as failed, so its thread is free for the next process', async () => {
    const user = stack.signUp();
    const thread = await user.createThread();
    const before = stack.anthropic.requests.length;
    stack.anthropic.delayMs = 5000;
    const reply = user.say(thread.id, 'hi');
    await vi.waitFor(() => expect(stack.anthropic.requests.length).toBeGreaterThan(before));
    stack.shutdown.abort();
    const events = await reply;
    stack.anthropic.delayMs = 0;

    expect(eventsOf(events, 'error')[0]).toMatchObject({
      type: 'urn:problem:service-unavailable',
      detail: 'The server shut down during this run. Send your message again.',
    });
    expect(eventsOf(events, 'done')[0]).toMatchObject({ status: 'aborted', reason: 'shutdown' });
    const rows = await stack.db.select().from(runs).where(eq(runs.threadId, thread.id));
    expect(
      rows.map(({ status, stopReason, reservedTokens }) => ({
        status,
        stopReason,
        reservedTokens,
      })),
    ).toEqual([{ status: 'failed', stopReason: 'shutdown', reservedTokens: 0 }]);
  });
});
