# Agent guide

A production-ready AI agent API in TypeScript: Mastra, Claude, Hono, Drizzle, and Postgres, with tools, approvals, memory, guardrails, budgets, and evals. The notes assistant is the sample agent to copy or replace.

| Path | Purpose |
|---|---|
| [docs/architecture.md](docs/architecture.md) | How a message becomes an agent run, and which module does what |
| [docs/api.md](docs/api.md) | Endpoints, stream events, and approvals |
| [docs/customize.md](docs/customize.md) | How to connect sign-in, add a tool, replace the sample notes, change the model, and add evals |
| [docs/deploy.md](docs/deploy.md) | Settings, the go-live checklist, costs, and tracing |
| [docs/errors.md](docs/errors.md) | Every problem type the API can return |
| [docs/decisions/](docs/decisions/) | Why it's built this way |
| `.agents/skills/` | Step-by-step guides for recurring tasks |
| `.mcp.json` | MCP servers for this project |

## Commands

| Task | Command |
|---|---|
| Run the agent and its Postgres | `pnpm dev`. Needs `ANTHROPIC_API_KEY` |
| Talk to it in the terminal | `pnpm chat` |
| Run all gates | `pnpm verify` |
| Test `pnpm dev` and the Docker image | `pnpm test:e2e` |
| Run the live evals | `pnpm eval` |
| Create a migration | `pnpm db:generate` |
| Regenerate the API contract | `pnpm openapi:generate` |

## Rules

- Run `pnpm verify` before committing or calling work done. As root, where the local Postgres can't run, set `TEST_DATABASE_URL` to a Postgres 18 server.
- For changes to Docker, Compose, or startup, run `pnpm test:e2e` too.
- If the check blocks you, fix the cause. Never edit `.agents/check.sh`, `.githooks/`, or the harness workflow to get past it, and never use `--no-verify`. If the request can't be done without that, stop and ask.
- After cloning, run `git config core.hooksPath .githooks` once to turn on the hook.
- Tests never call a real model. Script replies on the fake in `test/fake-anthropic.ts`. Only `pnpm eval` spends money, so ask before running it.
- Never send `temperature`, `top_p`, `top_k`, a forced `tool_choice`, or an assistant prefill. Current Claude models reject them.
- Serve one agent per deployment, because threads don't record their agent. To add one, follow [docs/customize.md](docs/customize.md#add-an-agent).
- Keep `@mastra/core` pinned to an exact version. Upgrade it on purpose, as in [docs/customize.md](docs/customize.md#upgrade-mastra).
- Give every tool that changes or deletes data `requireApproval: true`, and add an eval case for it.
- Tools reach data only through the request context, which holds one user's. Outside systems get the caller's own credentials, never a shared admin key.
- Add an environment variable only for what differs between deploys. Other limits go in `src/limits.ts`.
- Tools return `{ error }` for failures the model can act on, and throw for bugs.
- Throw `ProblemError` for every HTTP failure, and add new types to `src/platform/problem.ts` and `docs/errors.md`.
- Define routes with `createRoute()`. When an endpoint changes, run `pnpm openapi:generate` and commit `openapi.json` in the same change. A test fails on drift.
- Keep imports pointing one way: `http` to `agent` to `notes`, `db`, and `platform`. Only `src/http/` uses Hono. `test/unit/architecture.test.ts` enforces it.
- Never log prompts, messages, tool arguments or results, or tokens. Log errors as `err`, which `src/platform/logger.ts` reduces to what failed.
- Scope every thread and run to the caller's user ID. Return 404, not 403, for someone else's.
- Change the database by editing `src/db/schema.ts`, then running `pnpm db:generate`. Migrations are append-only, so never edit one that's committed. `pnpm db:check`, part of `pnpm verify`, fails on an edit since `origin/main`.
- Don't edit files listed in `.baseline.sha256`. They come from [opikdev/starters](https://github.com/opikdev/starters).
- Keep this file a short map, and put detail in `docs/`.
- Fix any doc your change makes wrong, in the same change.
- Record significant decisions with the `record-decision` skill.
- Back important rules with a lint rule, hook, or CI check.
