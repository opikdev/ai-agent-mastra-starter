# Architecture

A small Hono API in front of one Mastra agent. Hono owns HTTP: sign-in, limits, errors, and streaming. Mastra owns the agent loop: the model, tools, memory, guardrails, and approvals.

## How a message runs

1. **Sign-in.** `src/http/auth.ts` sends the caller's token to `AUTH_URL`, which answers with their user ID. Answers are cached for 30 seconds. The user's own notes go into the request, so no later step chooses whose data to use.
2. **Limits.** The request passes the per-network and per-user rate limits.
3. **Run.** In one transaction, `src/agent/runs.ts` claims the `Idempotency-Key`, if any, and opens a run row, and `src/agent/budget.ts` reserves the run's tokens. A thread has at most one open run, so two replies never interleave.
4. **Guardrails.** Control characters are stripped, then Haiku 5.5 checks the newest message for prompt injection. A flagged message ends the run as `blocked`. A check that fails ends it as `failed`.
5. **Agent.** `agent.stream()` calls Claude with the thread's latest messages. `src/agent/history.ts` first drops earlier runs' reasoning, as [decision 014](decisions/014-drop-past-reasoning.md) explains.
6. **Tools.** The model calls the tools in `src/agent/tools.ts`. `updateNote` and `deleteNote` pause for approval first.
7. **Relay.** `src/agent/relay.ts` turns Mastra's chunks into server-sent events. Each finished step moves its tokens from the reservation to the day's usage.
8. **Settle.** The run row gets its status and reason, and frees what's left of its reservation. A paused run is saved before the client hears about it, so it can approve at once.

An approval claims the paused run, reserves what's left of its token limit, then resumes it from Postgres. It works after a restart, or on another instance.

## Modules

| Path | Does |
|---|---|
| `src/index.ts` | Starts the server and the hourly cleanup, and shuts down cleanly |
| `src/app.ts` | Builds the Hono app: middleware, routes, and error handling |
| `src/config.ts` | Reads and checks the settings that differ per deploy |
| `src/limits.ts` | The limits that rarely do: run size, rate limits, and retention |
| `src/http/` | Sign-in, rate limits, retries, the OpenAPI routes and docs, and health |
| `src/agent/notes-assistant.ts` | The agent: instructions, model, tools, memory, and guardrails |
| `src/agent/tools.ts` | What the agent can do |
| `src/agent/context.ts` | What every agent call carries, and its options, shared by the API and the evals |
| `src/agent/runs.ts`, `budget.ts` | Run rows, approvals, retries, and token budgets |
| `src/agent/guardrail-usage.ts` | Reports the guardrail's tokens and failures, which Mastra drops |
| `src/notes/` | The sample notes, one user at a time |
| `src/platform/` | Errors, IDs, the logger, metrics, shutdown, and cleanup |
| `src/db/` | Schema, connections, migrations, and sample data |
| `test/fake-anthropic.ts` | A fake Messages API, which rejects the same mistakes Claude does |

## Dependencies

Imports point one way, so the agent can run without HTTP, as the evals do:

```mermaid
flowchart LR
  http --> agent --> notes --> db
  notes --> platform --> db
```

`http` and `agent` may also import anything to their right. Only `src/http/` imports Hono. `test/unit/architecture.test.ts` fails on any other import.

## Data

- `public`: the app's tables, managed by Drizzle: `notes`, `runs`, `token_usage`, `idempotency_keys`, and `rate_limits`.
- `mastra`: Mastra's tables for threads, messages, and paused runs. `src/db/migrate.ts` creates and upgrades them.

The app connects as `agent_app`, which can't change the schema. Migrations run as the owner.

Every hour, one instance deletes expired rows, finished runs and usage after 30 days, and threads nobody used for 90. It also fails approvals nobody answered, and runs a dead process left behind.
