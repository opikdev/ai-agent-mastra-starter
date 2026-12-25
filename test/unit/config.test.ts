import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';

const required = {
  DATABASE_URL: 'postgres://u:p@localhost/db',
  AUTH_URL: 'http://auth.test/me',
  ANTHROPIC_API_KEY: 'sk-test',
};

describe('loadConfig', () => {
  it('defaults to Sonnet 5.5 with Haiku 5.5 guardrails and safe limits', () => {
    expect(loadConfig(required)).toMatchObject({
      AGENT_MODEL: 'anthropic/claude-sonnet-5-5',
      GUARDRAIL_MODEL: 'anthropic/claude-haiku-5-5',
      DAILY_TOKEN_BUDGET: 500_000,
      TRUST_PROXY_HOPS: 0,
      CORS_ORIGINS: [],
      DOCS_ENABLED: false,
      SHUTDOWN_DRAIN_SECONDS: 5,
      SHUTDOWN_TIMEOUT_SECONDS: 30,
      OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT: false,
    });
  });

  it('treats empty variables as unset, as `KEY=` in .env and Compose send them', () => {
    const config = loadConfig({
      ...required,
      OTEL_EXPORTER_OTLP_ENDPOINT: '',
      CORS_ORIGINS: '',
      DAILY_TOKEN_BUDGET: '',
      DOCS_ENABLED: '',
    });
    expect(config.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
    expect(config.DAILY_TOKEN_BUDGET).toBe(500_000);
    expect(config.DOCS_ENABLED).toBe(false);
  });

  it('accepts the values shipped in .env.example, and asks for what they leave empty', () => {
    const shipped = parseEnv(readFileSync('.env.example', 'utf8'));
    expect(() => loadConfig({ ...shipped, ...required })).not.toThrow();
    for (const name of Object.keys(required)) {
      expect(() => loadConfig({ ...shipped, ...required, [name]: '' }), name).toThrow(name);
    }
  });

  it('parses lists and proxy hops', () => {
    const config = loadConfig({
      ...required,
      CORS_ORIGINS: 'https://a.test, https://b.test',
      TRUST_PROXY_HOPS: '2',
    });
    expect(config.CORS_ORIGINS).toEqual(['https://a.test', 'https://b.test']);
    expect(config.TRUST_PROXY_HOPS).toBe(2);
  });

  it.each(['debug', 'info', 'warn', 'error', 'silent'])('accepts LOG_LEVEL=%s', (level) => {
    expect(loadConfig({ ...required, LOG_LEVEL: level }).LOG_LEVEL).toBe(level);
  });

  it.each(['trace', 'fatal', 'INFO'])('rejects LOG_LEVEL=%s', (level) => {
    expect(() => loadConfig({ ...required, LOG_LEVEL: level })).toThrow(/LOG_LEVEL/);
  });

  it('accepts DEV_TOKEN in place of AUTH_URL outside production', () => {
    const env = { ...required, AUTH_URL: undefined, DEV_TOKEN: 'long-enough-token' };
    expect(loadConfig(env).DEV_TOKEN).toBe('long-enough-token');
  });

  it('needs no Anthropic key when no model is from Anthropic', () => {
    const env = {
      ...required,
      ANTHROPIC_API_KEY: undefined,
      AGENT_MODEL: 'openai/gpt-6',
      GUARDRAIL_MODEL: 'off',
    };
    expect(loadConfig(env).AGENT_MODEL).toBe('openai/gpt-6');
  });

  it.each([
    ['DATABASE_URL', { ...required, DATABASE_URL: undefined }],
    ['AUTH_URL', { ...required, AUTH_URL: undefined }],
    ['AUTH_URL', { ...required, AUTH_URL: 'ftp://auth.test' }],
    ['DEV_TOKEN', { ...required, DEV_TOKEN: 'short' }],
    ['DEV_TOKEN', { ...required, DEV_TOKEN: 'long-enough-token', NODE_ENV: 'production' }],
    ['ANTHROPIC_API_KEY', { ...required, ANTHROPIC_API_KEY: undefined }],
    ['DAILY_TOKEN_BUDGET', { ...required, DAILY_TOKEN_BUDGET: '0' }],
    ['DAILY_TOKEN_BUDGET', { ...required, DAILY_TOKEN_BUDGET: '99999' }],
    ['DOCS_ENABLED', { ...required, DOCS_ENABLED: 'maybe' }],
    ['TRUST_PROXY_HOPS', { ...required, TRUST_PROXY_HOPS: '-1' }],
    ['TRUST_PROXY_HOPS', { ...required, TRUST_PROXY_HOPS: '1.5' }],
    ['TRUST_PROXY_HOPS', { ...required, TRUST_PROXY_HOPS: 'true' }],
  ])('names %s when it is missing or invalid', (name, env) => {
    expect(() => loadConfig(env)).toThrow(name);
  });
});
