# Deploy

The image is published to `ghcr.io/<owner>/<repo>` for each `v*` tag, once CI passes and Trivy finds no fixable high or critical vulnerability. To try it on your machine, run `docker compose up --build --wait agent`. Compose signs you in with the token `compose-dev-token`.

## Settings

`src/config.ts` checks these at startup, and names any that are wrong. An empty variable counts as unset. Limits that rarely differ per deploy are in `src/limits.ts`.

| Variable | Default | Description |
|---|---|---|
| `DATABASE_URL` | Required | Postgres URL for the app role, `agent_app` |
| `MIGRATION_DATABASE_URL` | Required for migrations | Postgres URL for the owner role |
| `AUTH_URL` | Required in production | Says who a token belongs to. See [Connect your sign-in](customize.md#connect-your-sign-in) |
| `DEV_TOKEN` | None | Signs in without `AUTH_URL`. Refused in production |
| `ANTHROPIC_API_KEY` | Required for `anthropic/` models | Never logged or sent to tools |
| `ANTHROPIC_BASE_URL` | Anthropic's API | Sends model calls through a gateway |
| `AGENT_MODEL` | `anthropic/claude-sonnet-5-5` | Any Mastra model ID |
| `GUARDRAIL_MODEL` | `anthropic/claude-haiku-5-5` | The prompt injection check. `off` turns it off |
| `DAILY_TOKEN_BUDGET` | `500000` | Input plus output tokens per user per UTC day |
| `CORS_ORIGINS` | None | Comma-separated browser origins |
| `TRUST_PROXY_HOPS` | `0` | Proxies that append to `X-Forwarded-For`. See [TLS and proxies](#tls-and-proxies) |
| `DOCS_ENABLED` | `false` | Serves `/docs` and `/openapi.json` |
| `SHUTDOWN_DRAIN_SECONDS` | `5` | How long `/readyz` fails before the server stops accepting connections |
| `SHUTDOWN_TIMEOUT_SECONDS` | `30` | How long open runs get to finish before they're aborted |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | None | An OTLP over HTTP collector. Turns on traces and metrics |
| `OTEL_SERVICE_NAME` | The name in `package.json` | Service name on traces and metrics |
| `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT` | `false` | Puts messages and tool data in traces |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`, or `silent` |
| `NODE_ENV` | `production` in the image | |
| `PORT` | `3000` | |

## Go live

1. **Create the app role.** Run `docker/postgres/init.sql` once as the owner, on Postgres 18, then replace the dev password. psql reads the new one from the environment, so it stays out of files and shell history:

   ```sh
   psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
   \getenv password AGENT_APP_PASSWORD
   ALTER ROLE agent_app PASSWORD :'password';
   SQL
   ```

2. **Encrypt the database connection.** Add `?sslmode=verify-full&sslrootcert=<CA_FILE>` to both URLs, with your provider's CA bundle mounted.
3. **Keep secrets in your platform's secret store**, never in the image.
4. **Migrate before each release.** Run `node src/db/migrate.ts` from the new image as one job. Runners wait for each other, so a second one is harmless.
5. **Start the image**, and send traffic once `GET /readyz` returns 200. Use `/healthz` for liveness.
6. **Turn on point-in-time recovery.** Back up the whole database, because threads live in the `mastra` schema.

Any number of instances can run at once. Keep `databaseConnections` in `src/limits.ts` × instances below Postgres's `max_connections`.

All pending migrations run in one transaction and hold their locks until the end. On a large table, add constraints as `NOT VALID` and validate them in the next release, and create indexes by hand with `CONCURRENTLY` first.

## TLS and proxies

- Put the agent behind a load balancer that terminates TLS. It sends `Strict-Transport-Security` on every response.
- Set `TRUST_PROXY_HOPS` to the number of proxies in front, usually `1`. At `0`, every client shares the proxy's rate limit. Too high, and clients can fake their address.
- Set the proxy's read timeout above the run timeout, 120 seconds, and turn off response buffering for `text/event-stream`.

## Shutdown

On `SIGTERM`, `/readyz` fails for `SHUTDOWN_DRAIN_SECONDS`, so traffic moves away. Open runs then get `SHUTDOWN_TIMEOUT_SECONDS` to finish. The rest are aborted: each frees its tokens and thread, and tells its client to send the message again.

Set the drain to at least your health check's interval × its failure threshold. Set the platform's grace period, such as Kubernetes `terminationGracePeriodSeconds`, above drain + timeout + 15 seconds.

## Costs

A message costs at least one Sonnet call and one Haiku call. At Claude's list prices, a user who spends the whole default budget costs at most about $5 a day, if it's all Sonnet output. Sonnet 5.5 is $2 per million input tokens and $10 per million output, and Haiku 5.5 is $0.10 and $0.50.

- **Budget:** each run reserves 100,000 tokens before it starts, and gives back what it doesn't use. So parallel messages can't overspend, and a user with less than that left has to wait until 00:00 UTC. Every token counts the same, whichever model spent it, cached or not.
- **Run limit:** a run stops before a step that could pass its reservation. One very large tool result can still pass it.
- **Caching:** the instructions and the conversation so far are cached between model calls. Cache reads cost a tenth of the input price or less.

## Traces, metrics, and logs

Set `OTEL_EXPORTER_OTLP_ENDPOINT` to export over OTLP/HTTP. The other standard `OTEL_*` variables apply too.

- **Traces:** each request, its queries, and each agent run, model call, and tool call. Messages, replies, and tool data stay out unless you turn them on.
- **Metrics:** `gen_ai.client.token.usage` by model, `agent.run.duration` by status and reason, HTTP durations, and the connection pool.
- **Logs:** JSON lines with a request ID, which error responses repeat. They never hold prompts, replies, tool data, or tokens. Alert on `event: "guardrail.failed"`, because messages are refused while the check is down.
