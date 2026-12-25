import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { startFakeAnthropic } from '../fake-anthropic.ts';

const { DATABASE_URL: _d, PORT: _p, AUTH_URL: _a, DEV_TOKEN: _t, ...inherited } = process.env;

/** Collects what a program prints, and waits for text to appear in it. */
function watch(program: ChildProcess) {
  let output = '';
  const read = (chunk: Buffer) => {
    output += chunk;
  };
  program.stdout?.on('data', read);
  program.stderr?.on('data', read);
  return async (text: string) => {
    const deadline = Date.now() + 20_000;
    while (!output.includes(text)) {
      if (Date.now() > deadline) throw new Error(`Never printed "${text}":\n${output}`);
      if (program.exitCode !== null) throw new Error(`Exited before "${text}":\n${output}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
}

/** The project without its `.env` and `.data`, so the test never touches a developer's own. */
async function cleanProject(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'dev-test-'));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  for (const name of ['docker', 'migrations', 'node_modules', 'package.json', 'scripts', 'src']) {
    await symlink(resolve(name), join(folder, name));
  }
  return folder;
}

/** Starts a script, and stops it when the test ends, even by a timeout. */
function run(script: string, cwd: string, env: NodeJS.ProcessEnv) {
  const program = spawn(process.execPath, [script], { cwd, env });
  const exited = once(program, 'exit').then(([code]) => code as number | null);
  onTestFinished(async () => {
    program.kill('SIGTERM');
    await exited;
  });
  return { program, exited, prints: watch(program) };
}

it('pnpm dev runs the agent with its own database, and pnpm chat talks to it', async () => {
  const project = await cleanProject();
  const anthropic = await startFakeAnthropic();
  onTestFinished(() => anthropic.close());
  const env = {
    ...inherited,
    ANTHROPIC_API_KEY: 'fake-key',
    ANTHROPIC_BASE_URL: anthropic.url,
    GUARDRAIL_MODEL: 'off',
  };
  const dev = run('scripts/dev.ts', project, env);
  await dev.prints('Agent ready on http://localhost:');

  anthropic.replies.push(
    { tool: { name: 'createNote', input: { title: 'From chat' } } },
    { text: 'Saved it.' },
    { tool: { name: 'deleteNote', input: { id: 'note_1' } } },
    { text: 'I kept it.' },
  );
  const chat = run('scripts/chat.ts', project, env);
  await chat.prints('> ');
  // The second line arrives before its prompt does.
  chat.program.stdin.write('Save a note\nDelete note_1\n');
  await chat.prints('Saved it.');
  await chat.prints('Run deleteNote {"id":"note_1"}? (y/n)');
  chat.program.stdin.write('n\n');
  await chat.prints('I kept it.');
  chat.program.stdin.end();
  expect(await chat.exited).toBe(0);

  dev.program.kill('SIGTERM');
  expect(await dev.exited).toBe(0);
});

it('pnpm dev names a missing key before it starts anything', async () => {
  const dev = run('scripts/dev.ts', await cleanProject(), {
    ...inherited,
    ANTHROPIC_API_KEY: '',
  });
  await dev.prints('ANTHROPIC_API_KEY: is required');
  expect(await dev.exited).toBe(1);
});
