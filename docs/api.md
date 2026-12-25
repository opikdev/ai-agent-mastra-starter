# API

Every `/v1` route needs `Authorization: Bearer <token>`, with the token your app gives its users. [Connect your sign-in](customize.md#connect-your-sign-in) says how it's checked. Errors are [Problem Details](errors.md). `openapi.json` describes the whole API, and the server shows it at `/docs` when `DOCS_ENABLED=true`, as in `pnpm dev`.

| Method | Path | Does |
|---|---|---|
| `POST` | `/v1/threads` | Starts a thread. Body: `{ "title"?: string }` |
| `GET` | `/v1/threads?limit&cursor` | Lists your threads, most recently updated first |
| `GET` | `/v1/threads/{id}` | Gets a thread and its latest 100 messages |
| `DELETE` | `/v1/threads/{id}` | Deletes a thread and its messages |
| `POST` | `/v1/threads/{id}/messages` | Sends a message, and streams the reply. Body: `{ "content": string }`, up to 8,000 characters |
| `POST` | `/v1/runs/{id}/approval` | Approves or declines a paused tool call, and streams the rest |
| `GET` | `/v1/usage` | Shows today's tokens: used, `reserved` by streaming runs, `remaining`, and `dailyBudget` |
| `GET` | `/healthz` | Liveness |
| `GET` | `/readyz` | Readiness: Postgres is reachable and the server isn't shutting down |

`limit` is 1 to 100, 20 by default. Pass `meta.nextCursor` as `cursor` for the next page.

## Try it

With `pnpm dev` running:

```sh
TOKEN=$(cat .data/dev-token)
THREAD=$(curl -s localhost:3000/v1/threads -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{}' | jq -r .id)
curl -N localhost:3000/v1/threads/$THREAD/messages -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"content":"What notes do I have?"}'
```

`scripts/chat.ts` is a small TypeScript client that reads the stream and answers approvals.

## Stream events

Message and approval responses are `text/event-stream`. Each event's `data` is JSON:

| Event | Data | When |
|---|---|---|
| `run` | `{ runId, threadId }` | First, always |
| `text` | `{ delta }` | Each piece of the reply |
| `tool-call` | `{ toolCallId, toolName, args }` | The model calls a tool |
| `tool-result` | `{ toolCallId, toolName, result }` | A tool returns. A failure the model can act on is `{ error }` |
| `tool-error` | `{ toolCallId, toolName, detail }` | A tool crashed. The model is told and may try another way |
| `approval-required` | `{ runId, toolCallId, toolName, args }` | A tool waits for approval. It comes just before `done` |
| `blocked` | `{ reason }` | The guardrail blocked the message |
| `error` | A Problem Details object | The run failed |
| `done` | `{ runId, status, reason, usage }` | Last, unless the client disconnected |

`usage` counts every model call, the guardrail's too: `inputTokens`, `outputTokens`, and how much of the input was `cacheReadInputTokens` or `cacheWriteInputTokens`. The stream also sends a `: keepalive` comment every 10 seconds, so proxies don't close it while the model thinks.

## How a run ends

Show anything but `completed` as unfinished:

| `status` | `reason` | Means |
|---|---|---|
| `completed` | `null` | The model finished its answer |
| `incomplete` | `max_tokens` | One reply hit the output limit, so it's cut off |
| `incomplete` | `context_window` | The conversation filled the model's context window |
| `incomplete` | `max_steps` | The run used all its model calls before answering |
| `incomplete` | `token_limit` | The next step could have passed the run's token limit |
| `refused` | `refusal` | The model declined to answer |
| `awaiting_approval` | `null` | A tool waits for [approval](#approve-a-tool-call) |
| `blocked` | `null` | The guardrail flagged the message |
| `failed` | `guardrail_unavailable` | The guardrail couldn't run, so the agent never read the message |
| `failed` | `model_error`, `error` | The model provider or the server failed |
| `failed` | `budget_exceeded` | The budget couldn't cover the rest of the run after a decision, so the tool wasn't called |
| `aborted` | `timeout`, `shutdown` | The run took too long, or the server shut down |

An `error` event comes before every `failed` or `aborted` one. Whatever the status, except `awaiting_approval`, the thread takes messages again. The limits are in `src/limits.ts`.

## Approve a tool call

When `approval-required` arrives, show the user `toolName` and `args`, then send the decision. You can send it before `done` arrives:

```sh
curl -N localhost:3000/v1/runs/$RUN_ID/approval -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"toolCallId":"'$TOOL_CALL_ID'","approved":true}'
```

To decline, send `"approved": false` and an optional `reason`, which the model sees. Each decision counts once, and a second one returns `409 approval-not-pending`. Until you decide, new messages on the thread return `409 approval-pending`. After 24 hours the run fails, which frees the thread.

## Retry safely

Send an `Idempotency-Key` with each message, such as a UUID, so a retry after a dropped connection can't send it twice. The key lasts 24 hours:

| The first request | A retry with the same key |
|---|---|
| Never started a run, or its run failed before the agent called a tool | Runs |
| Started a run that's going, paused, or finished | `409 duplicate-request`, with its `runId` and `runStatus`. Read the reply with `GET /v1/threads/{id}` |
| Started a run that failed after the agent called a tool | `409 duplicate-request` with `runStatus: "failed"`. Read the thread to see what the tool did, then send again with a new key |

The same key with another body or thread returns `422 idempotency-key-reused`.

## Rate limits

Each client network gets 300 requests a minute, and each user 20 messages and approvals. An IPv6 network is a /64. Every `/v1` response says what's left in the `RateLimit` and `RateLimit-Policy` headers of [draft-ietf-httpapi-ratelimit-headers](https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/), and a 429 adds `Retry-After`.
