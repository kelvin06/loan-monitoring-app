# Loan app

## Stack
One Cloudflare Worker: Vue 3 + vue-router (`src/web`), Hono API in TypeScript (`src/worker`), D1 (`migrations/`). Vite, Vitest. Local only: never run `wrangler login`, `deploy` or anything with `--remote`.

## Commands
`npm ci`, `npm run db:migrate`, `npm run dev`, `npm test`, `npm run typecheck`, `npm run build`.

## Rules
- **Money is whole centavos** (integers), rates are whole basis points, dates are `YYYY-MM-DD` in Asia/Manila, `*_at` columns are Unix seconds (UTC). Never use floating point for money.
- **Lender scoping.** D1 has no row-level security. All SQL lives in `src/worker/data.ts`. Its functions take the session context first and use `ctx.lenderId` / `ctx.borrowerId`; never take a lender or borrower id from the request. The only exceptions are the admin functions named in `docs/data-model.md`, "Isolation". A record outside the scope answers the same as a missing one.
- **History is never edited or deleted.** The database refuses it; do not weaken or work around a trigger. Never use `INSERT OR IGNORE` or `OR REPLACE`.
- **Writes** are one D1 `batch()` each, with their audit row (`docs/data-model.md`, "Writes"). Do not match on the error text of a failed commit.
- **API errors** are `{"error":{"code","message"}}` (`src/shared/api.ts`), with no internals. Unknown `/api` paths answer 404 JSON.
- No secrets, account ids or real personal data in the repo or in logs.

## Where the rules are
- `docs/loan-rules.md`: how money and roles work, with worked examples.
- `docs/data-model.md`: tables, what the database enforces, isolation, sign-in, what is not checked.
