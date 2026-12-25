import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eventsOf, startStack, type TestStack } from '../helpers.ts';

let stack: TestStack;
beforeAll(async () => {
  stack = await startStack();
});
afterAll(() => stack.close());

describe('notes', () => {
  it('lists them newest first, a page at a time', async () => {
    const { notes, addNote } = stack.signUp();
    for (const title of ['A', 'B', 'C']) await addNote(title);
    const first = await notes.list({ limit: 2 });
    expect(first.map((note) => note.title)).toEqual(['C', 'B']);
    const second = await notes.list({ limit: 2, before: first[1]?.id });
    expect(second.map((note) => note.title)).toEqual(['A']);
    expect(await notes.list({ limit: 2, before: 'junk' })).toEqual([]);
  });

  it('changes only the fields it’s given, even none', async () => {
    const { notes, addNote } = stack.signUp();
    const note = await addNote('Plan', 'old');
    expect(await notes.update(note.id, { body: 'new' })).toMatchObject({
      title: 'Plan',
      body: 'new',
    });
    expect(await notes.update(note.id, {})).toMatchObject({ title: 'Plan', body: 'new' });
  });

  it('hides another user’s note from every operation', async () => {
    const [owner, intruder] = [stack.signUp(), stack.signUp()];
    const note = await owner.addNote('Private');
    expect(await intruder.notes.get(note.id)).toBeUndefined();
    expect(await intruder.notes.update(note.id, { title: 'Mine' })).toBeUndefined();
    expect(await intruder.notes.remove(note.id)).toBe(false);
    expect(await owner.notes.get(note.id)).toMatchObject({ title: 'Private' });
  });

  it.each(['junk', 'note_00000000000000000000000000000000'])('finds nothing for %s', async (id) => {
    const { notes } = stack.signUp();
    expect(await notes.get(id)).toBeUndefined();
    expect(await notes.update(id, { title: 'x' })).toBeUndefined();
    expect(await notes.remove(id)).toBe(false);
  });

  it('updates a note through the agent, once the user approves', async () => {
    const user = stack.signUp();
    const note = await user.addNote('Plan', 'old');
    const thread = await user.createThread();
    stack.reply({ tool: { name: 'updateNote', input: { id: note.id, body: 'new' } } });
    const paused = await user.say(thread.id, 'Change the plan to new');
    const [approval] = eventsOf(paused, 'approval-required');
    expect(await user.notes.get(note.id)).toMatchObject({ body: 'old' });
    stack.reply({ text: 'Updated.' });
    await user.decide(approval.runId, approval.toolCallId, true);
    expect(await user.notes.get(note.id)).toMatchObject({ body: 'new' });
  });
});
