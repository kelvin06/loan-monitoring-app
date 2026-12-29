# Loan app

Lending records for lenders and their borrowers, in Philippine pesos. Vue web app and a TypeScript API (Hono) in one Cloudflare Worker, with a D1 (SQLite) database.

This is the project skeleton: a health check, a placeholder home page that shows its result, and a not-found page. There is no sign-in yet. It runs **locally only**: no Cloudflare account, login or deploy is needed.

## Run it

Needs Node 22.12 or newer and npm.

```sh
npm ci
npm run db:migrate
npm run dev
```

`db:migrate` creates the local database under `.wrangler/` and applies `migrations/`. If it asks to continue, answer `y`. Open the address that `npm run dev` prints (normally http://localhost:5173). The home page should say "Database is answering"; "Database check failed" usually means the migration has not been applied. `/api/health` answers `{"ok":true,"db":true}` when the database is ready, and 503 if the migration has not been applied.

## Commands

| Command | Does |
| --- | --- |
| `npm run dev` | Web app and Worker with hot reload |
| `npm run db:migrate` | Apply new migrations to the local database |
| `npm test` | Tests, on their own throwaway database |
| `npm run typecheck` | Type check web, Worker, tests and config |
| `npm run build` | Build into `dist/` |
| `npm run preview` | Build, then serve the build on the local Worker runtime |

To start the local database again from nothing, stop the server, delete `.wrangler/` and run `npm run db:migrate`.

## Layout

```text
migrations/    database schema
src/worker/    API; all SQL is in data.ts
src/web/       Vue app
src/shared/    types both sides use
test/worker/   API and schema tests, run inside the Workers runtime
test/node/     applies the migration with wrangler; tests the web app's API client
docs/          loan rules and data model
```

## Known noise in `npm test`

- A notice that `@cloudflare/vitest-pool-workers` was renamed to `@cloudflare/vitest-plugin`. Moving to it is not done yet.
- One `uncaught exception ... FOREIGN KEY constraint failed` log, from the test that saves a loan without its seal. The test expects that failure.
