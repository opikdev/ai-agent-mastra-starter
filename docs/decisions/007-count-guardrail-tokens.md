# 007. Count the guardrail's tokens

- **Status**: accepted, revised 2026-12-25
- **Context**: The prompt injection check calls Haiku on every message, but Mastra's detector drops that call's usage, so the budget missed it.
- **Decision**: Give the detector a model that reports each call's usage and failures to the run that made it, through the request context. Add its tokens to the run's and the day's totals when the run ends.
- **Consequences**:
  - A Haiku token uses as much budget as a Sonnet token. Usage used to be split by model, which doubled every usage field for little use. The token metric still names the model.
  - A process that dies mid-run loses that run's guardrail tokens, at most one check's worth.
  - It relies on two Mastra details, which tests cover: the detector accepts a dynamic model, and the router passes on the provider's usage.
