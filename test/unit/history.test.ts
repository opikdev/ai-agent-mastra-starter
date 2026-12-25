import type { ProcessLLMRequestArgs } from '@mastra/core/processors';
import { describe, expect, it } from 'vitest';
import { DropPastReasoning } from '../../src/agent/history.ts';

type Prompt = ProcessLLMRequestArgs['prompt'];

const user = (text: string): Prompt[number] => ({
  role: 'user',
  content: [{ type: 'text', text }],
});
const reasoning = { type: 'reasoning' as const, text: 'Hmm.' };
const assistant = (...content: Extract<Prompt[number], { role: 'assistant' }>['content']) => ({
  role: 'assistant' as const,
  content,
});

function sent(apiProviderId: string, prompt: Prompt) {
  const args = { prompt, apiProviderId } as unknown as ProcessLLMRequestArgs;
  return new DropPastReasoning().processLLMRequest(args)?.prompt ?? prompt;
}

describe('DropPastReasoning', () => {
  const answer = { type: 'text' as const, text: 'Yes.' };
  const prompt = [
    user('One'),
    assistant(reasoning, answer),
    user('Two'),
    assistant(reasoning),
    user('Three'),
    assistant(reasoning, answer),
  ];

  it('keeps what earlier runs said, and the current run’s reasoning', () => {
    expect(sent('anthropic.messages', prompt)).toEqual([
      user('One'),
      assistant(answer),
      user('Two'),
      user('Three'),
      assistant(reasoning, answer),
    ]);
  });

  it('changes nothing for other providers', () => {
    expect(sent('openai.responses', prompt)).toBe(prompt);
  });
});
