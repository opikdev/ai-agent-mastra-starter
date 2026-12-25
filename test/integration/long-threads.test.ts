import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AnthropicRequest } from '../fake-anthropic.ts';
import { eventsOf, startStack, type TestStack } from '../helpers.ts';

const memoryMessages = 4;

let stack: TestStack;
beforeAll(async () => {
  stack = await startStack({}, { memoryMessages, agentRequestsPerMinute: 100 });
});
afterAll(() => stack.close());

function thinkingIn(request: AnthropicRequest | undefined): number {
  return JSON.stringify(request?.messages).split('"type":"thinking"').length - 1;
}

/** The fake rejects reasoning replayed in a changed conversation, so `completed` proves it's fine. */
describe('a thread longer than the agent’s memory', () => {
  it('keeps answering after the oldest messages drop out', async () => {
    const user = stack.signUp();
    const thread = await user.createThread();
    for (let turn = 1; turn <= memoryMessages + 1; turn += 1) {
      stack.reply(
        { tool: { name: 'listNotes', input: {} }, thinking: true },
        { text: `Answer ${turn}`, thinking: true },
      );
      const events = await user.say(thread.id, `Question ${turn}`);
      expect(eventsOf(events, 'done')[0], `turn ${turn}`).toMatchObject({ status: 'completed' });
    }
    const sent = JSON.stringify(stack.anthropic.requests.at(-1)?.messages);
    expect(sent).not.toContain('Question 1');
    expect(sent).toContain(`Answer ${memoryMessages}`);
  });

  it('keeps the current run’s reasoning between its steps, and across an approval', async () => {
    const user = stack.signUp();
    const note = await user.addNote('Old');
    const thread = await user.createThread();
    for (let turn = 1; turn <= memoryMessages; turn += 1) {
      stack.reply({ text: `Answer ${turn}`, thinking: true });
      await user.say(thread.id, `Question ${turn}`);
    }
    stack.reply(
      { tool: { name: 'listNotes', input: {} }, thinking: true },
      { tool: { name: 'deleteNote', input: { id: note.id } }, thinking: true },
    );
    const paused = await user.say(thread.id, 'Delete the old one');
    expect(thinkingIn(stack.anthropic.requests.at(-1))).toBe(1);

    const [approval] = eventsOf(paused, 'approval-required');
    stack.reply({ text: 'Deleted.', thinking: true });
    const resumed = await user.decide(approval.runId, approval.toolCallId, true);
    expect(eventsOf(resumed, 'done')[0]).toMatchObject({ status: 'completed' });
    expect(thinkingIn(stack.anthropic.requests.at(-1))).toBe(2);

    const next = await user.say(thread.id, 'Thanks');
    expect(eventsOf(next, 'done')[0]).toMatchObject({ status: 'completed' });
    expect(thinkingIn(stack.anthropic.requests.at(-1))).toBe(0);
  });
});
