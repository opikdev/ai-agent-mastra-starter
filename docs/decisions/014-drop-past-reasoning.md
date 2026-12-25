# 014. Drop reasoning from earlier runs

- **Status**: accepted
- **Context**: Claude signs its reasoning for the exact conversation before it, and current models reject a request where that conversation changed. The agent remembers a thread's latest 20 messages, so once a thread passed that, every request dropped old messages but replayed the reasoning that followed them. Long threads could stop working for good.
- **Decision**: Before each Claude call, drop the reasoning of earlier runs from the prompt, always, not only once the thread is long. Keep the current run's, which its tool calls need. Stored messages don't change.
- **Consequences**:
  - A thread keeps working at any length, and its first message behaves like its hundredth.
  - Claude sees what it said and did in earlier runs, but not why.
  - The first call of each run reads slightly less from the prompt cache.
  - The fake Messages API checks signatures the same way, so any test that breaks the rule fails.
  - Rejected: keeping reasoning until the thread is long, which moves the change to the moment that's hardest to test.
