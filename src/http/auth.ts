import { createHash, timingSafeEqual } from 'node:crypto';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import type { Notes } from '../notes/store.ts';
import { ProblemError } from '../platform/problem.ts';
import type { AppEnv } from './router.ts';

interface AuthOptions {
  /** Answers a GET that carries a caller's bearer token with who they are, or with 401. */
  authUrl?: string | undefined;
  /** Signs in as `devUserId` without asking anyone. The config refuses it in production. */
  devToken?: string | undefined;
  /** Opens the user's own notes for the tools. */
  notesOf: (userId: string) => Notes;
  fetch?: typeof fetch;
}

/** Who `DEV_TOKEN` signs in as. `pnpm dev` seeds this user's notes. */
export const devUserId = 'dev-user';

const timeoutMs = 5_000;
const cacheTtlMs = 30_000;
const maxCachedTokens = 10_000;
/** Long enough for a JWT. */
const maxTokenLength = 8_192;
const bearerScheme = /^bearer +(\S+)$/i;

const userId = z.string().min(1).max(255);
/** OpenID Connect's userinfo endpoint calls the user ID `sub`. Most "who am I" APIs say `id`. */
const identitySchema = z
  .union([z.object({ sub: userId }), z.object({ id: userId })])
  .transform((user) => ('sub' in user ? user.sub : user.id));

function unauthorized(detail: string) {
  return new ProblemError('unauthorized', detail, { headers: { 'WWW-Authenticate': 'Bearer' } });
}

function unavailable(cause: unknown) {
  return new ProblemError(
    'service-unavailable',
    "Couldn't check the token with the sign-in service. Retry shortly.",
    { cause, headers: { 'Retry-After': '5' } },
  );
}

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Accepts your app's own bearer tokens. `AUTH_URL` says whose each one is, and the answer is
 * cached for 30 seconds under the token's hash. If it can't answer, the request is refused.
 */
export function createRequireAuth({
  authUrl,
  devToken,
  notesOf,
  fetch: send = fetch,
}: AuthOptions) {
  const verified = new Map<string, { userId: string; expiresAt: number }>();
  const devDigest = devToken ? digest(devToken) : undefined;

  async function ask(url: string, token: string): Promise<string> {
    let response: Response;
    try {
      response = await send(url, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw unavailable(error);
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      throw unauthorized('The token is invalid or expired. Sign in again.');
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw unavailable(new Error(`AUTH_URL answered with HTTP ${response.status}`));
    }
    const identity = identitySchema.safeParse(await response.json().catch(() => undefined));
    if (!identity.success) {
      throw unavailable(new Error('AUTH_URL answered without a user ID in `sub` or `id`'));
    }
    return identity.data;
  }

  async function identify(token: string): Promise<string> {
    const hash = digest(token);
    if (devDigest && timingSafeEqual(hash, devDigest)) return devUserId;
    if (!authUrl) throw unauthorized('The token is invalid.');

    const key = hash.toString('hex');
    const cached = verified.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.userId;
    verified.delete(key);
    const id = await ask(authUrl, token);
    if (verified.size >= maxCachedTokens) {
      const oldest = verified.keys().next().value;
      if (oldest) verified.delete(oldest);
    }
    verified.set(key, { userId: id, expiresAt: Date.now() + cacheTtlMs });
    return id;
  }

  return createMiddleware<AppEnv>(async (c, next) => {
    const token = bearerScheme.exec(c.req.header('authorization') ?? '')?.[1];
    if (!token) throw unauthorized('Send your token as Authorization: Bearer <token>.');
    if (token.length > maxTokenLength) throw unauthorized('The token is too long.');
    const id = await identify(token);
    c.set('user', { userId: id, notes: notesOf(id) });
    await next();
  });
}
