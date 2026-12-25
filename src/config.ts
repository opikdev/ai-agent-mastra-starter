import { z } from 'zod';
import { limits } from './limits.ts';
import { project } from './platform/project.ts';

const list = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

const positive = (fallback: number) => z.coerce.number().int().positive().default(fallback);
const atLeastZero = (fallback: number) => z.coerce.number().int().min(0).default(fallback);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
    DATABASE_URL: z.url(),
    AUTH_URL: z.url({ protocol: /^https?$/ }).optional(),
    DEV_TOKEN: z.string().min(16).optional(),
    ANTHROPIC_API_KEY: z.string().min(1).optional(),
    AGENT_MODEL: z.string().min(1).default('anthropic/claude-sonnet-5-5'),
    GUARDRAIL_MODEL: z.string().min(1).default('anthropic/claude-haiku-5-5'),
    DAILY_TOKEN_BUDGET: positive(500_000),
    CORS_ORIGINS: list,
    TRUST_PROXY_HOPS: atLeastZero(0),
    DOCS_ENABLED: z.stringbool().default(false),
    SHUTDOWN_DRAIN_SECONDS: atLeastZero(5),
    SHUTDOWN_TIMEOUT_SECONDS: positive(30),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
    OTEL_SERVICE_NAME: z.string().min(1).default(project.name),
    OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT: z.stringbool().default(false),
  })
  .refine((env) => env.AUTH_URL || env.DEV_TOKEN, {
    path: ['AUTH_URL'],
    message: 'is required, so the agent can check who is calling. See docs/customize.md',
  })
  .refine((env) => !(env.DEV_TOKEN && env.NODE_ENV === 'production'), {
    path: ['DEV_TOKEN'],
    message: 'must not be set in production, because it skips sign-in. Set AUTH_URL instead',
  })
  .refine(
    (env) =>
      env.ANTHROPIC_API_KEY ||
      ![env.AGENT_MODEL, env.GUARDRAIL_MODEL].some((model) => model.startsWith('anthropic/')),
    {
      path: ['ANTHROPIC_API_KEY'],
      message: 'is required for anthropic/ models. Get one at https://platform.claude.com',
    },
  );

export type Config = z.infer<typeof envSchema>;

/** An empty variable, such as `KEY=` in `.env` or Compose's `${KEY:-}`, counts as unset. */
function withoutEmpty(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  { runTokens } = { runTokens: limits.runTokens },
): Config {
  const result = envSchema
    .refine((parsed) => parsed.DAILY_TOKEN_BUDGET >= runTokens, {
      path: ['DAILY_TOKEN_BUDGET'],
      message: `must be at least ${runTokens}, which one run reserves, or no run could start`,
    })
    .safeParse(withoutEmpty(env));
  if (!result.success) {
    const fields = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Invalid environment: ${fields.join('; ')}`);
  }
  return result.data;
}
