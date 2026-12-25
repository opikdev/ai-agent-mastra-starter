import { RequestContext } from '@mastra/core/request-context';
import { describe, expect, it } from 'vitest';
import { cases } from '../../evals/cases.ts';
import { createNotesAssistant } from '../../src/agent/notes-assistant.ts';
import { listNotes, notesTools } from '../../src/agent/tools.ts';
import type { Notes } from '../../src/notes/store.ts';

function context(notes?: Partial<Notes>) {
  const requestContext = new RequestContext();
  requestContext.set('userId', 'usr_1');
  if (notes) requestContext.set('notes', notes);
  return { requestContext } as never;
}

describe('notes tools', () => {
  it('needs approval for exactly the tools that change or delete notes', () => {
    const gated = Object.entries(notesTools)
      .filter(([, tool]) => tool.requireApproval === true)
      .map(([name]) => name);
    expect(gated.sort()).toEqual(['deleteNote', 'updateNote']);
  });

  it('has an eval case that calls each tool needing approval', () => {
    const called = cases.flatMap((testCase) =>
      testCase.gates
        .filter((gate) => gate.id === 'check-called-tool')
        .map((gate) => gate.description),
    );
    for (const [name, tool] of Object.entries(notesTools)) {
      if (tool.requireApproval !== true) continue;
      expect(called, name).toContain(`Checks that "${name}" was called`);
    }
  });

  it('trims long bodies to a preview, and points to the next page only when there is one', async () => {
    const all = ['3', '2', '1'].map((id) => ({
      id: `note_${id}`,
      title: 'Long',
      body: 'x'.repeat(500),
      createdAt: 'x',
      updatedAt: 'y',
    }));
    const notes = {
      list: async ({ limit, before }: { limit: number; before?: string | undefined }) => {
        const from = before ? all.findIndex((note) => note.id === before) + 1 : 0;
        return all.slice(from, from + limit);
      },
    };
    const preview = (id: string) => ({
      id: `note_${id}`,
      title: 'Long',
      preview: 'x'.repeat(200),
      updatedAt: 'y',
    });
    expect(await listNotes.execute?.({ limit: 2 }, context(notes))).toEqual({
      notes: [preview('3'), preview('2')],
      nextCursor: 'note_2',
    });
    expect(await listNotes.execute?.({ limit: 2, cursor: 'note_2' }, context(notes))).toEqual({
      notes: [preview('1')],
      nextCursor: null,
    });
  });

  it('refuses to run without the caller’s notes', async () => {
    const result = await listNotes.execute?.({ limit: 5 }, context());
    expect(result).toMatchObject({ error: true });
    expect(JSON.stringify(result)).toContain('caller’s notes');
  });

  it('stops the agent before any model call when the context is missing', async () => {
    const agent = createNotesAssistant({
      model: 'anthropic/claude-sonnet-5-5',
      guardrailModel: 'off',
      memoryMessages: 5,
    });
    await expect(agent.stream('hi')).rejects.toThrow('caller’s notes');
  });

  it('lets bugs throw instead of hiding them from the logs', async () => {
    const notes = {
      list: async () => {
        throw new TypeError('bug');
      },
    };
    await expect(listNotes.execute?.({ limit: 5 }, context(notes))).rejects.toThrow('bug');
  });
});
