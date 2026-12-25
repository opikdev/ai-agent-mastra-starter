# 013. Keep limits that rarely change in code

- **Status**: accepted
- **Context**: The agent had 32 environment variables. Most were limits, such as steps per run or days to keep a thread, that a team picks once for every environment. They hid the few settings a deploy needs.
- **Decision**: An environment variable is for what differs between deploys: addresses, secrets, models, the budget, and logging. Everything else is a constant with a comment in `src/limits.ts`.
- **Consequences**:
  - Changing a limit is a reviewed code change, and needs a new image.
  - Tests pass their own limits to `createApp()`, instead of strings through the environment.
