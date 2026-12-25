import { and, eq, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { runs, tokenUsage } from '../db/schema.ts';
import { ProblemError } from '../platform/problem.ts';

export interface Usage {
  /** Every input token, including those read from or written to the prompt cache. */
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheWriteInputTokens: number;
}

export type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0];

export function emptyUsage(): Usage {
  return { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 };
}

export function addUsage(target: Usage, usage: Usage): void {
  target.inputTokens += usage.inputTokens;
  target.outputTokens += usage.outputTokens;
  target.cacheReadInputTokens += usage.cacheReadInputTokens;
  target.cacheWriteInputTokens += usage.cacheWriteInputTokens;
}

/** What the budget counts: input plus output tokens, whichever model spent them. */
export function tokensOf(usage: Pick<Usage, 'inputTokens' | 'outputTokens'>): number {
  return usage.inputTokens + usage.outputTokens;
}

const today = sql`(now() at time zone 'utc')::date`;

function secondsUntilUtcMidnight(now = new Date()): number {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((midnight - now.getTime()) / 1000));
}

export interface BudgetLimits {
  dailyTokens: number;
  /** Tokens one run may spend, and so what starting one reserves. */
  runTokens: number;
  staleRunMs: number;
}

export function createBudget(db: Db, limits: BudgetLimits) {
  const { dailyTokens, runTokens, staleRunMs } = limits;

  async function used(userId: string): Promise<Usage> {
    const [row] = await db
      .select({
        inputTokens: tokenUsage.inputTokens,
        outputTokens: tokenUsage.outputTokens,
        cacheReadInputTokens: tokenUsage.cacheReadInputTokens,
        cacheWriteInputTokens: tokenUsage.cacheWriteInputTokens,
      })
      .from(tokenUsage)
      .where(and(eq(tokenUsage.userId, userId), eq(tokenUsage.day, today)));
    return row ?? emptyUsage();
  }

  /** Tokens the user's streaming runs hold but haven't spent yet. */
  async function reserved(userId: string): Promise<number> {
    const [row] = await db
      .select({ tokens: sql<string>`coalesce(sum(${runs.reservedTokens}), 0)` })
      .from(runs)
      .where(and(eq(runs.userId, userId), eq(runs.status, 'running')));
    return Number(row?.tokens ?? 0);
  }

  /**
   * Today's spent tokens and the user's held ones, read in one statement, so both come from the
   * same snapshot. A step that settles moves tokens from held to spent in one transaction, so the
   * sum never drops between two separate reads that could see either side of it.
   */
  async function committed(tx: Transaction, userId: string) {
    const result = await tx.execute<{ spent: string; held: string }>(sql`
      select
        coalesce((
          select ${tokenUsage.inputTokens} + ${tokenUsage.outputTokens}
          from ${tokenUsage}
          where ${tokenUsage.userId} = ${userId} and ${tokenUsage.day} = ${today}
        ), 0) as spent,
        coalesce((
          select sum(${runs.reservedTokens})
          from ${runs}
          where ${runs.userId} = ${userId} and ${runs.status} = 'running'
        ), 0) as held
    `);
    const row = result.rows[0];
    return { spent: Number(row?.spent ?? 0), held: Number(row?.held ?? 0) };
  }

  return {
    dailyTokens,
    runTokens,
    staleRunMs,
    used,
    reserved,

    /**
     * Holds `tokens` for a run that's about to stream, inside the caller's transaction, and
     * returns what it held. A per-user lock serializes this check, so concurrent runs can't all
     * pass it. Runs left running by a dead process are failed first, which frees what they held.
     */
    async reserve(tx: Transaction, userId: string, tokens: number): Promise<number> {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`budget:${userId}`}, 0))`,
      );
      await tx
        .update(runs)
        .set({ status: 'failed', stopReason: 'stale', pending: null, reservedTokens: 0 })
        .where(
          and(
            eq(runs.userId, userId),
            eq(runs.status, 'running'),
            lt(runs.updatedAt, sql`now() - make_interval(secs => ${staleRunMs / 1000})`),
          ),
        );

      const { spent, held } = await committed(tx, userId);
      if (spent + held + tokens <= dailyTokens) return tokens;

      if (spent + tokens > dailyTokens) {
        const retryAfter = secondsUntilUtcMidnight();
        throw new ProblemError(
          'budget-exceeded',
          `A run needs ${tokens} tokens free, and ${Math.max(0, dailyTokens - spent)} of today's ${dailyTokens} are left. The budget resets at 00:00 UTC, in ${retryAfter} seconds.`,
          { headers: { 'Retry-After': String(retryAfter) } },
        );
      }
      throw new ProblemError(
        'budget-exceeded',
        `Your other runs hold ${held} tokens of today's budget until they finish. Retry once one ends.`,
        { headers: { 'Retry-After': '5' } },
      );
    },

    /**
     * Records tokens a run spent, adds them to the run's total, and takes them off its
     * reservation, in one transaction, so spent plus held never counts them twice.
     */
    async spend(runId: string, userId: string, usage: Usage): Promise<void> {
      const tokens = tokensOf(usage);
      if (tokens === 0) return;
      await db.transaction(async (tx) => {
        await tx
          .insert(tokenUsage)
          .values({
            userId,
            day: today,
            ...usage,
          })
          .onConflictDoUpdate({
            target: [tokenUsage.userId, tokenUsage.day],
            set: {
              inputTokens: sql`${tokenUsage.inputTokens} + ${usage.inputTokens}`,
              outputTokens: sql`${tokenUsage.outputTokens} + ${usage.outputTokens}`,
              cacheReadInputTokens: sql`${tokenUsage.cacheReadInputTokens} + ${usage.cacheReadInputTokens}`,
              cacheWriteInputTokens: sql`${tokenUsage.cacheWriteInputTokens} + ${usage.cacheWriteInputTokens}`,
              updatedAt: sql`now()`,
            },
          });
        await tx
          .update(runs)
          .set({
            reservedTokens: sql`greatest(0, ${runs.reservedTokens} - ${tokens})`,
            spentTokens: sql`${runs.spentTokens} + ${tokens}`,
          })
          .where(eq(runs.id, runId));
      });
    },
  };
}

export type Budget = ReturnType<typeof createBudget>;
