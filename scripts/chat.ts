import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';

interface Approval {
  runId: string;
  toolCallId: string;
  toolName: string;
  args: unknown;
}

const saved = (file: string) => readFile(file, 'utf8').catch(() => undefined);

const url = process.env.AGENT_URL ?? (await saved('.data/url'));
const token = process.env.AGENT_TOKEN ?? (await saved('.data/dev-token'));
if (!url || !token) {
  console.error('Start the agent with pnpm dev, or set AGENT_URL and AGENT_TOKEN.');
  process.exit(1);
}

async function post(path: string, body: unknown): Promise<Response> {
  const response = await fetch(`${url}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(((await response.json()) as { detail: string }).detail);
  return response;
}

/** Prints one stream of server-sent events, and returns the approval it stopped at, if any. */
async function print(response: Response): Promise<Approval | undefined> {
  let approval: Approval | undefined;
  let buffer = '';
  for await (const text of response.body?.pipeThrough(new TextDecoderStream()) ?? []) {
    buffer += text;
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      const event = /^event: (.*)$/m.exec(frame)?.[1];
      const data = JSON.parse(/^data: (.*)$/m.exec(frame)?.[1] ?? 'null');
      if (event === 'text') process.stdout.write(data.delta);
      if (event === 'tool-call') console.log(`[${data.toolName}]`);
      if (event === 'approval-required') approval = data;
      if (event === 'blocked') console.log(data.reason);
      if (event === 'error') console.log(data.detail);
      if (event === 'done' && data.status === 'incomplete') console.log(`\n[${data.reason}]`);
    }
  }
  console.log();
  return approval;
}

const terminal = createInterface({ input: process.stdin, output: process.stdout });
let inputEnded = false;
terminal.on('close', () => {
  inputEnded = true;
});
terminal.on('SIGINT', () => process.exit(0));
// Keeps lines typed before the next prompt. `terminal.question()` drops them.
const lines = terminal[Symbol.asyncIterator]();

async function ask(prompt: string): Promise<string> {
  if (!inputEnded) {
    terminal.setPrompt(prompt);
    terminal.prompt();
  }
  const { done, value } = await lines.next();
  if (done) process.exit(0);
  return value.trim();
}

const thread = (await (await post('/v1/threads', {})).json()) as { id: string };
console.log('Ask about your notes. Press Ctrl+C to stop.\n');

/** Prints the reply, or what went wrong. Returns the approval that's still waiting, if any. */
async function send(path: string, body: unknown, waiting?: Approval) {
  try {
    return await print(await post(path, body));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return waiting;
  }
}

for (;;) {
  const content = await ask('> ');
  if (!content) continue;
  let approval = await send(`/v1/threads/${thread.id}/messages`, { content });
  while (approval) {
    const { runId, toolCallId, toolName, args } = approval;
    const answer = await ask(`Run ${toolName} ${JSON.stringify(args)}? (y/n) `);
    const approved = answer.toLowerCase() === 'y';
    approval = await send(`/v1/runs/${runId}/approval`, { toolCallId, approved }, approval);
  }
}
