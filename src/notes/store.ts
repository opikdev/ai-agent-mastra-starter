import { and, desc, eq, lt } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { notes } from '../db/schema.ts';
import { fromPublicId, toPublicId } from '../platform/public-id.ts';

export interface Note {
  id: string;
  title: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

/** One user's notes. A note that doesn't exist, or belongs to someone else, is undefined. */
export interface Notes {
  /** Newest first. `before` is the last note ID of the previous page. */
  list(page: { limit: number; before?: string | undefined }): Promise<Note[]>;
  get(id: string): Promise<Note | undefined>;
  create(note: { title: string; body: string }): Promise<Note>;
  update(
    id: string,
    changes: { title?: string | undefined; body?: string | undefined },
  ): Promise<Note | undefined>;
  remove(id: string): Promise<boolean>;
}

function present(row: typeof notes.$inferSelect): Note {
  return {
    id: toPublicId('note', row.id),
    title: row.title,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Binds the user here, so no tool can read or change anyone else's notes. */
export function createNotes(db: Db, userId: string): Notes {
  const own = (uuid: string) => and(eq(notes.id, uuid), eq(notes.userId, userId));

  return {
    async list({ limit, before }) {
      const uuid = before === undefined ? undefined : fromPublicId('note', before);
      if (uuid === null) return [];
      const rows = await db
        .select()
        .from(notes)
        // IDs are UUIDv7, so they sort by creation time.
        .where(and(eq(notes.userId, userId), uuid ? lt(notes.id, uuid) : undefined))
        .orderBy(desc(notes.id))
        .limit(limit);
      return rows.map(present);
    },

    async get(id) {
      const uuid = fromPublicId('note', id);
      if (!uuid) return undefined;
      const [row] = await db.select().from(notes).where(own(uuid));
      return row && present(row);
    },

    async create({ title, body }) {
      const [row] = await db.insert(notes).values({ userId, title, body }).returning();
      if (!row) throw new Error('Note insert returned no row');
      return present(row);
    },

    async update(id, changes) {
      const uuid = fromPublicId('note', id);
      if (!uuid) return undefined;
      const [row] = await db
        .update(notes)
        // Drizzle refuses an update with nothing to set, so this always sets one column.
        .set({ ...changes, updatedAt: new Date() })
        .where(own(uuid))
        .returning();
      return row && present(row);
    },

    async remove(id) {
      const uuid = fromPublicId('note', id);
      if (!uuid) return false;
      const { rowCount } = await db.delete(notes).where(own(uuid));
      return rowCount === 1;
    },
  };
}
