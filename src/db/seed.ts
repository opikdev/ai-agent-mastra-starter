import { eq } from 'drizzle-orm';
import { devUserId } from '../http/auth.ts';
import { createDb, createPool } from './client.ts';
import { notes } from './schema.ts';

if (process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to seed: NODE_ENV is production');
}
const connectionString = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required to seed');

const pool = createPool(connectionString, 30_000, 1);
try {
  const db = createDb(pool);
  const [existing] = await db.select().from(notes).where(eq(notes.userId, devUserId)).limit(1);
  if (!existing) {
    const userId = devUserId;
    // One at a time, so their IDs keep this order.
    for (const note of [
      { title: 'Groceries', body: 'eggs, milk, rice' },
      { title: 'Trip to Lisbon', body: 'Flight on 12 May. Hotel near Alfama.' },
      { title: 'Old draft', body: 'Ask the agent to delete this one.' },
    ]) {
      await db.insert(notes).values({ userId, ...note });
    }
    console.log('Added sample notes');
  }
} finally {
  await pool.end();
}
