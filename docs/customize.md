# Customize

## Connect your sign-in

Set `AUTH_URL` to an endpoint in your app that says who a token belongs to. For each request, the agent sends it a `GET` with the caller's `Authorization: Bearer <token>`. It should answer:

| The token | Answer |
|---|---|
| Is valid | `200` with the user's ID as `id` or `sub`: `{ "id": "usr_123" }` |
| Isn't | `401` |

Most apps already have one, such as `GET /v1/users/me`. Answers are cached for 30 seconds, so a revoked token works for up to that long. If the endpoint is down, requests get `503`.

An OpenID Connect `userinfo` endpoint works too, but it accepts tokens issued to any app that shares the provider. If others do, check the token yourself in `src/http/auth.ts` instead: verify the JWT with `jose`, including its audience.

`DEV_TOKEN` signs in as `dev-user` without `AUTH_URL`. The server refuses to start with it in production.

## Change what the agent does

1. Edit `instructions` in `src/agent/notes-assistant.ts`.
2. Update the cases in `evals/cases.ts`, and their scripted replies in `test/unit/evals.test.ts`.
3. Run `pnpm verify`, then `pnpm eval`.

## Add a tool

1. Add it to `src/agent/tools.ts` with `createTool` and `requestContextSchema: agentContextSchema`, and list it in `notesTools`.
2. Read data only through the request context, such as `requestContext.get('notes')`, which holds one user's data.
3. Return `{ error }` for a failure the model can act on. Throw for a bug.
4. Set `requireApproval: true` if it changes or deletes data, or costs money.
5. Test it with a scripted reply in `test/integration/`, and add an eval case.

## Replace the sample notes

To use your own tables, change `src/db/schema.ts`, run `pnpm db:generate`, and replace `src/notes/store.ts` and `src/db/seed.ts`. Keep the user ID bound in one place, as `createNotes(db, userId)` does.

To call your own API instead, act as the caller, never with a shared admin key:

1. Write a client that takes the caller's token, with a timeout on every call.
2. In `src/http/auth.ts`, build it from `token` where `notes` is set, and add it to `agentContextSchema` in `src/agent/context.ts`.
3. Pass the tool's `abortSignal` to each call, so a run that ends cancels it.

Never put the token itself in the context.

## Change the model

Set `AGENT_MODEL` to any [Mastra model ID](https://mastra.ai/models) and that provider's API key, then run `pnpm eval`.

Current Claude models reject `temperature`, `top_p`, `top_k`, a forced `tool_choice`, and an assistant prefill, so don't add them. A model newer than the pinned Mastra needs a [Mastra upgrade](#upgrade-mastra) first.

## Change the guardrails

They're in `guardrails()` in `src/agent/notes-assistant.ts`. Mastra has more in `@mastra/core/processors`, for personal data and moderation. One that calls a model adds a call per message: give it `monitoredGuardrailModel(id)`, so its tokens count and its failures reach the run, and `errorStrategy: 'strict'`.

The check is only the first layer. Approvals, and reaching only the caller's data, limit what an injected instruction can do.

## Evals

Each case in `evals/cases.ts` gives the agent some notes and one message, then checks what it did.

| Command | Model | Tells you |
|---|---|---|
| `pnpm test` | Fake, with scripted replies | The cases and tools work |
| `pnpm eval` | The real one, for under $0.25 | The model behaves |

`pnpm eval` fails below an 85% pass rate, or `EVAL_THRESHOLD`. Models vary, so rerun before you change anything. The `Evals` workflow runs it weekly if the repo has an `ANTHROPIC_API_KEY` secret.

To add a case, add its scripted replies to `golden` in `test/unit/evals.test.ts` too. Use each check type once per case, because Mastra keys results by type.

## Add an agent

A deployment serves one agent, because threads don't record which one they belong to. To add another, copy `notes-assistant.ts`, return the new agent from `createMastra()`, and deploy it with its own database.

To serve several from one deployment, register each in `createMastra()`, save an agent ID in the thread's `metadata`, and read it in `ownThread()` in `src/http/agent-routes.ts` to pick the agent. Test that a thread only ever runs its own.

## Upgrade Mastra

`@mastra/core` is pinned to an exact version, because the relay, the guardrail, and the evals rely on details that can change in any release. Bump every `@mastra/*` package together, read Mastra's changelog, then run `pnpm verify`, `pnpm test:e2e`, and `pnpm eval`.
