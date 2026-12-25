/** How far a run may go, and how long data is kept. Change them here: they rarely differ per deploy. */
export const limits = {
  /** Model calls in one run. */
  maxSteps: 8,
  /** Output tokens in one model call, thinking included. */
  maxOutputTokens: 16_000,
  runTimeoutMs: 120_000,
  /** Tokens one run may spend, across its approvals. Starting a run reserves this many. */
  runTokens: 100_000,
  /** Earlier messages the agent sees. */
  memoryMessages: 20,

  /** Per client network. */
  requestsPerMinute: 300,
  /** Messages and approvals, per user. */
  agentRequestsPerMinute: 20,

  /** An approval nobody answers fails after this long, which unlocks its thread. */
  approvalHours: 24,
  /** Finished runs and daily token usage. */
  runRetentionDays: 30,
  /** Threads nobody used, with their messages. 0 keeps them. */
  threadRetentionDays: 90,

  /** Postgres connections per process, shared with Mastra. */
  databaseConnections: 10,
  statementTimeoutMs: 5_000,
};

export type Limits = typeof limits;

/** A run still marked running after this long belongs to a process that died. */
export function staleRunMs({ runTimeoutMs }: Pick<Limits, 'runTimeoutMs'>): number {
  return runTimeoutMs + 30_000;
}
