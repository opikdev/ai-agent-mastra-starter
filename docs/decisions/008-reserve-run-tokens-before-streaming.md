# 008. Reserve a run's tokens before it streams

- **Status**: accepted, revised 2026-12-25
- **Context**: The budget was checked before a run and spending recorded after, so parallel messages all passed the check: 10 at once spent 2,280 tokens against a 1,200 budget.
- **Decision**: Cap each run at `runTokens`, across its approvals, and reserve that much in the transaction that opens the run, under a per-user lock. Move each step's tokens from the reservation to the day's usage, stop before a step that could pass it, and free the rest at the end.
- **Consequences**:
  - Parallel runs, on any number of instances, can't spend more than the budget, except by one step with an unusually large input.
  - The budget also limits how many runs a user has at once, five by default, so there's no separate setting for it.
  - A user can't start a run with less than `runTokens` left today, so keep the budget several times larger.
  - If the budget can't cover the rest of a paused run, a decision ends it, which frees the thread.
  - A crashed process holds its reservations until they go stale, 30 seconds after the run timeout.
