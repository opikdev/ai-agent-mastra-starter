import { writeFileSync } from 'node:fs';
import { createBudget } from '../src/agent/budget.ts';
import { createMastra } from '../src/agent/mastra.ts';
import { createRuns } from '../src/agent/runs.ts';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { createDb, createPool } from '../src/db/client.ts';
import { limits, staleRunMs } from '../src/limits.ts';
import { createLogger } from '../src/platform/logger.ts';

const databaseUrl = 'postgres://unused@127.0.0.1/unused';
const config = loadConfig({
  DATABASE_URL: databaseUrl,
  AUTH_URL: 'http://unused.invalid',
  GUARDRAIL_MODEL: 'off',
  AGENT_MODEL: 'openai/unused',
  LOG_LEVEL: 'silent',
  DOCS_ENABLED: 'true',
});
const pool = createPool(databaseUrl, 1000, 1);
const db = createDb(pool);
const { mastra, agent } = createMastra(config, pool, limits);
const budget = createBudget(db, {
  dailyTokens: config.DAILY_TOKEN_BUDGET,
  runTokens: limits.runTokens,
  staleRunMs: staleRunMs(limits),
});
const app = createApp({
  config,
  limits,
  db,
  logger: createLogger('silent'),
  agent,
  budget,
  runs: createRuns(db, budget),
});

const response = await app.request('/openapi.json');
writeFileSync('openapi.json', `${JSON.stringify(await response.json(), null, 2)}\n`);
await mastra.shutdown();
await pool.end();
