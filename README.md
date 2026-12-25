# AI agent Mastra starter

A production-ready AI agent API in TypeScript that you can run with one command and customize with coding agents. It uses Mastra and Claude, and it's already wired with tools, approvals, memory, guardrails, budgets, evals, and tracing.

[![CI](https://github.com/opikdev/ai-agent-mastra-starter/actions/workflows/ci.yml/badge.svg)](https://github.com/opikdev/ai-agent-mastra-starter/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

The sample agent is a notes assistant. It reads and edits the signed-in user's notes, which live in this project's own Postgres. Swap in your own tools to build a support agent, an ops copilot, or an assistant inside your product.

## Features

- **One command to run:** `pnpm dev` starts Postgres, adds sample notes, and serves the agent. No Docker, no other service.
- **Claude by default:** Sonnet 5.5 runs the agent and Haiku 5.5 checks input. Any [Mastra model](https://mastra.ai/models) works through one variable.
- **Your app's sign-in:** callers send the token your app already gives them. Every thread, note, and run belongs to one user.
- **Human approval:** updates and deletes pause until the user approves. Approvals survive restarts.
- **Streaming API:** server-sent events for text, tool calls, approvals, and why a run stopped, with Problem Details errors, an OpenAPI document, and safe retries.
- **Memory:** threads and messages in Postgres, which keep working however long a thread gets.
- **Guardrails:** a prompt injection check that blocks the message when it can't run.
- **Cost control:** a daily token budget per user, reserved before each run starts, plus prompt caching and rate limits.
- **Evals:** free, repeatable eval tests in CI, and live evals against the real model with one command.
- **Ready to deploy:** a small non-root image, clean shutdown, health checks, JSON logs, and OpenTelemetry.
- **Agent-ready:** `AGENTS.md`, skills, and checks that run on every commit.

## Quick start

You need Node 26 or later, pnpm, and an [Anthropic API key](https://platform.claude.com):

```sh
git clone https://github.com/opikdev/ai-agent-mastra-starter
cd ai-agent-mastra-starter
pnpm install
export ANTHROPIC_API_KEY=<YOUR_KEY>
pnpm dev
```

You can put the key in a `.env` file instead. Then talk to the agent from another terminal:

```sh
pnpm chat
```

Ask "What notes do I have?", then "Delete my old draft", which waits for you to approve it.

`pnpm dev` prints the address, usually <http://localhost:3000>, with the API docs at `/docs`. To call the API yourself, send the token in `.data/dev-token`, as [docs/api.md](docs/api.md) shows.

## Start your own project

Create a renamed copy with [pik](https://github.com/opikdev/pik). It downloads this starter's latest release, then sets your project name and GitHub owner:

```sh
pik new ai-agent-mastra-starter my-agent
```

Or select **Use this template** on GitHub. That copy keeps the name `ai-agent-mastra-starter` and the owner `opikdev`, so follow `pik.yaml` by hand: swap the `replace` text, delete the `exclude` paths, and run the `setup` commands.

## Usage

| Task | Command |
|---|---|
| Run the agent, with its own Postgres in `.data/` | `pnpm dev` |
| Talk to it in the terminal | `pnpm chat` |
| Run lint, types, migrations check, tests, and repo checks | `pnpm verify` |
| Test the production image, which needs Docker | `pnpm test:e2e` |
| Run the live evals against Claude, for under $0.25 | `pnpm eval` |
| Create a migration | `pnpm db:generate` |
| Regenerate `openapi.json` after an endpoint changes | `pnpm openapi:generate` |

Tests never call a real model. They use a fake Anthropic API, so they're free and repeatable.

To connect your app's sign-in, set `AUTH_URL`, as [Connect your sign-in](docs/customize.md#connect-your-sign-in) shows. To change how far a run may go, edit `src/limits.ts`.

- [API](docs/api.md): endpoints, stream events, and approvals
- [Architecture](docs/architecture.md): how a message becomes an agent run
- [Customize](docs/customize.md): sign-in, tools, models, evals, and guardrails
- [Deploy](docs/deploy.md): settings, the go-live checklist, costs, and tracing
- [Errors](docs/errors.md): every problem type the API returns

## Project structure

| Path | Purpose |
|---|---|
| `src/agent/` | The agent, its tools, runs, budgets, and Mastra wiring |
| `src/http/` | Routes, auth, rate limits, idempotency, and the OpenAPI document |
| `src/platform/` | Problem Details errors, the logger, metrics, shutdown, and cleanup |
| `src/notes/` | The sample notes the agent works on |
| `src/limits.ts` | How far a run may go, rate limits, and how long data is kept |
| `src/db/` | Schema, connections, the migration runner, and sample data |
| `migrations/` | Generated SQL migrations, which are append-only |
| `openapi.json` | The API's OpenAPI 3.1 document, generated from the routes |
| `evals/` | Eval cases and the runner |
| `scripts/` | `pnpm dev`, `pnpm chat`, and the local Postgres |
| `test/` | Unit, integration, and end-to-end tests, and the fake model they use |
| `docs/` | [API](docs/api.md), [architecture](docs/architecture.md), guides, and [decisions](docs/decisions/) |

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, and follow the [code of conduct](CODE_OF_CONDUCT.md).

## Security

Report vulnerabilities as described in [SECURITY.md](SECURITY.md). The agent only reaches the caller's own data, and approvals guard every change, as [decision 002](docs/decisions/002-act-as-the-caller.md) explains.

## License

Released under the [MIT License](LICENSE).
