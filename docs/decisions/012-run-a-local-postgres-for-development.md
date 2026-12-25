# 012. Run a local Postgres for development

- **Status**: accepted
- **Context**: Trying the agent took Docker, six containers, and a login to another project's API. Coding tools that open several copies of a project need one command that runs without setup and doesn't collide.
- **Decision**: `pnpm dev` and the tests start real Postgres 18 binaries from the `embedded-postgres` package, through `scripts/postgres.ts`. Each folder gets its own data in `.data/postgres` and a random port on `127.0.0.1`. `DATABASE_URL` and `TEST_DATABASE_URL` select another server.
- **Consequences**:
  - Development, tests, and production run the same engine, roles, and permissions. Only the image tests need Docker.
  - Installing downloads about 120 MB on a Mac, and less on Linux. The image leaves it out.
  - The package's versions are all tagged beta, so `package.json` pins an exact one.
  - If `pnpm dev` is killed with `SIGKILL`, Postgres keeps running until the next `pnpm dev` in that folder stops it.
