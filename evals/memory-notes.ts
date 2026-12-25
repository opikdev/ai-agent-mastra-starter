import type { Note, Notes } from '../src/notes/store.ts';

const now = '2026-11-01T00:00:00.000Z';

/** Notes in memory, so evals need no database. `start` holds the newest first. */
export function createMemoryNotes(start: Array<Pick<Note, 'id' | 'title' | 'body'>>): Notes {
  const notes = start.map((note): Note => ({ ...note, createdAt: now, updatedAt: now }));
  const find = (id: string) => notes.find((note) => note.id === id);

  return {
    async list({ limit, before }) {
      const from = before ? notes.findIndex((note) => note.id === before) + 1 : 0;
      return notes.slice(from, from + limit);
    },
    async get(id) {
      return find(id);
    },
    async create({ title, body }) {
      const id = `note_new_${notes.length}`;
      const note = { id, title, body, createdAt: now, updatedAt: now };
      notes.unshift(note);
      return note;
    },
    async update(id, { title, body }) {
      const note = find(id);
      if (!note) return undefined;
      note.title = title ?? note.title;
      note.body = body ?? note.body;
      return note;
    },
    async remove(id) {
      const index = notes.findIndex((note) => note.id === id);
      if (index === -1) return false;
      notes.splice(index, 1);
      return true;
    },
  };
}
