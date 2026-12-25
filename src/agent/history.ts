import type { ProcessLLMRequestArgs, Processor } from '@mastra/core/processors';

/**
 * Sends Claude its reasoning from the current run only.
 *
 * Claude signs each block of reasoning for the exact conversation before it, and rejects the
 * request if that changed. Memory drops the oldest messages once a thread is long enough, which
 * changes what came before every later block. Earlier runs' replies and tool calls stay.
 */
export class DropPastReasoning implements Processor {
  readonly id = 'drop-past-reasoning';

  processLLMRequest({ prompt, model, apiProviderId }: ProcessLLMRequestArgs) {
    // Other providers don't sign the conversation, and some need reasoning beside its tool call.
    if (!(apiProviderId ?? model.provider).startsWith('anthropic')) return undefined;
    // The newest user message starts the current run. A run resumed after approval adds none.
    const start = prompt.findLastIndex((message) => message.role === 'user');
    return {
      prompt: prompt.flatMap((message, index) => {
        if (index > start || message.role !== 'assistant') return [message];
        const content = message.content.filter((part) => part.type !== 'reasoning');
        return content.length > 0 ? [{ ...message, content }] : [];
      }),
    };
  }
}
