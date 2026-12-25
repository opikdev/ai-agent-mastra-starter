# 002. Act as the caller

- **Status**: accepted, revised 2026-12-25
- **Context**: An agent that can reach every user's data is one prompt injection away from leaking it. A login of its own would duplicate the app's users and sessions. Sign-in used to go through a full notes API, so nobody could run the starter without a second service.
- **Decision**: Accept the app's own bearer tokens, and ask one endpoint, `AUTH_URL`, whose each one is. Bind that user ID to the data the tools get, so neither a tool nor the model can name another user. Allow a fixed `DEV_TOKEN` for development, and refuse to start with it in production.
- **Consequences**:
  - Any app with a "who am I" endpoint works, whatever it's built with.
  - If that endpoint is down, requests get 503. A revoked token keeps working for up to 30 seconds.
  - The token stays in the sign-in code. Tests check that it never reaches Postgres or traces.
  - `AUTH_URL` can't check which app a token was issued for. An app that shares an identity provider has to verify the audience itself.
