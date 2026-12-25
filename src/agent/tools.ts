import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { agentContextSchema } from './context.ts';

const previewLength = 200;

const noteId = z.string().min(1).max(100).describe('The note ID, such as note_0190a7e4...');

/** Goes back to the model as data, so it can explain or try again. Bugs throw instead. */
function missing(id: string) {
  return { error: `Note ${id} does not exist. List the notes to find the right ID.` };
}

export const listNotes = createTool({
  id: 'list-notes',
  requestContextSchema: agentContextSchema,
  description:
    'Lists the user’s notes, newest first, with a preview of each body. Pass nextCursor from a result to get the next page.',
  inputSchema: z.object({
    limit: z.number().int().min(1).max(50).default(20).describe('Notes per page.'),
    cursor: z.string().max(100).optional().describe('nextCursor from a previous result.'),
  }),
  execute: async ({ limit, cursor }, { requestContext }) => {
    const found = await requestContext.get('notes').list({ limit: limit + 1, before: cursor });
    const page = found.slice(0, limit);
    return {
      notes: page.map(({ id, title, body, updatedAt }) => ({
        id,
        title,
        preview: body.slice(0, previewLength),
        updatedAt,
      })),
      nextCursor: found.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  },
});

export const getNote = createTool({
  id: 'get-note',
  requestContextSchema: agentContextSchema,
  description: 'Gets one note with its full body.',
  inputSchema: z.object({ id: noteId }),
  execute: async ({ id }, { requestContext }) =>
    (await requestContext.get('notes').get(id)) ?? missing(id),
});

export const createNote = createTool({
  id: 'create-note',
  requestContextSchema: agentContextSchema,
  description: 'Creates a note. Each call creates a new note, so call it once per note.',
  inputSchema: z.object({
    title: z.string().trim().min(1).max(200).describe('Short title.'),
    body: z.string().max(10_000).default('').describe('Note text.'),
  }),
  execute: async (input, { requestContext }) => requestContext.get('notes').create(input),
});

export const updateNote = createTool({
  id: 'update-note',
  requestContextSchema: agentContextSchema,
  description:
    'Changes a note’s title, body, or both. The user must approve the change before it runs.',
  inputSchema: z.object({
    id: noteId,
    title: z.string().trim().min(1).max(200).optional().describe('New title.'),
    body: z.string().max(10_000).optional().describe('New body. Replaces the whole body.'),
  }),
  requireApproval: true,
  execute: async ({ id, ...changes }, { requestContext }) =>
    (await requestContext.get('notes').update(id, changes)) ?? missing(id),
});

export const deleteNote = createTool({
  id: 'delete-note',
  requestContextSchema: agentContextSchema,
  description: 'Deletes a note for good. The user must approve it before it runs.',
  inputSchema: z.object({ id: noteId }),
  requireApproval: true,
  execute: async ({ id }, { requestContext }) =>
    (await requestContext.get('notes').remove(id)) ? { deleted: id } : missing(id),
});

export const notesTools = { listNotes, getNote, createNote, updateNote, deleteNote };
