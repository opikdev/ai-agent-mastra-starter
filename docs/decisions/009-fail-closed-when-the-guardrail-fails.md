# 009. Fail closed when the guardrail fails

- **Status**: accepted, revised 2026-12-25
- **Context**: Mastra's prompt injection detector let a message through when its own model call failed, and said so only on the console. An outage, or an attacker who can cause one, turned the check off without anyone noticing.
- **Decision**: Refuse the message when the check can't run. The run ends as `failed` with reason `guardrail_unavailable`, and logs a `guardrail.failed` warning. There's no setting to let messages through instead. `GUARDRAIL_MODEL=off` turns the check off on purpose.
- **Consequences**:
  - An outage at the guardrail's provider makes the agent unavailable, which the error says.
  - The user's message is stripped from the error before Mastra prints it.
