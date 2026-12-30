# Loan App

Lending records for lenders and their borrowers, in Philippine pesos. Vue web app and a TypeScript API (Hono) in one Cloudflare Worker, with a D1 (SQLite) database.

So far: sign-in, sign-out and password change for the admin, lenders and borrowers, the admin's management of lenders, each lender's management of its borrowers, loan defaults and loans (create, list, ledger, cancel), payments and undoing the latest one, the lender's list of what is due, and the calculation engine with the totals on the admin list and on borrowers. Borrowers cannot see their loans in the app yet. It runs **locally only**: no Cloudflare account, login or deploy is needed.

## Run it

Needs Node 22.12 or newer and npm.

```sh
npm ci
npm run db:migrate
```

Then make the secret and the admin (both once, below), and start the app:

```sh
npm run dev
```

`db:migrate` creates the local database under `.wrangler/` and applies `migrations/`. If it asks to continue, answer `y`. Open the address that `npm run dev` prints (normally http://localhost:5173). The app opens on the sign-in page. `/api/health` answers `{"ok":true,"db":true}` when the database is ready, and 503 if the migration has not been applied.

## The secret

Sign-in needs one secret, `APP_SECRET` (at least 32 characters), in a file named `.dev.vars` in the project root. You create it yourself; it is never committed and coding agents must not open or create it. This command writes a random one and refuses to overwrite an existing file:

```sh
node -e "require('fs').writeFileSync('.dev.vars', 'APP_SECRET=' + require('crypto').randomBytes(48).toString('base64url') + '\n', { flag: 'wx' })"
```

- **Losing or changing this secret breaks every password.** Keep a copy somewhere safe. After a change, the admin needs `reset` and everyone else a new temporary password.
- Without it (or with a shorter one) sign-in and password change answer "not available" and the server log says why.
- `npm run build` and `npm run preview` **copy `.dev.vars` into `dist/loan_app/`**. `dist/` is not committed and the browser is not served that folder, but do not share or upload it. Delete `dist/` when you are done with it.

## The admin account

There is one admin. This command creates it and prints a temporary password once:

```sh
node scripts/admin.mjs create --email you@example.com
```

Forgot the password, or it expired (7 days)? This gives the same admin a new temporary password, ends its sessions and clears its lockout:

```sh
node scripts/admin.mjs reset
```

Sign in with the email, leaving the lender code empty; the app asks you to choose a password (10 to 128 characters). Both commands work on the local database only, and read the secret from `.dev.vars` (or from `APP_SECRET` if that is set in your shell; it must be the same value the app uses).

## Lenders

The admin adds, edits, suspends and reactivates lenders and issues them new temporary passwords; lenders are never deleted. A temporary password and the lender code are shown when the lender is added. The password cannot be shown again: if it is lost, issue a new one. A lender sees when its password was last reset.

- **Suspend** signs the lender out and refuses its sign-in and writes. Its borrowers can still sign in.
- **Changing a lender's email** (more than upper or lower case) signs the lender out.
- **Reset password** signs the lender out and clears the lockout on its login (not on the address it tried from).

## Borrowers

A lender adds, finds, views and edits its own borrowers (name, email, mobile, optional address) and issues them new temporary passwords; borrowers are never deleted. A temporary password is shown once, when the borrower is added or the password reset. The borrower signs in with the lender's code, their email and that password. The list searches by name or email, 50 to a page, with what each borrower owes; a search term is never put in a web address. A borrower's page lists their loans, to read only. Changing a borrower's email (more than upper or lower case) signs them out.

## Settings

A lender saves its loan defaults: interest method, monthly rate, penalty percent, grace days and up to 10 named fees (a fixed amount or a percent of the principal). Nothing is assumed before the first save. They will prefill new loans and never change saved ones. Leaving the screen, or signing out, with unsaved changes asks first.

## Loans

A lender creates a loan for one of its borrowers, prefilled from its settings and editable, and sees the schedule before saving. The release date is today or up to 5 years back, with a warning when it is past. A saved loan cannot be changed. The loan list searches by borrower and filters by Active, Fully paid or Cancelled; a loan's ledger shows its terms, fees, schedule, entries and totals as of today in Manila. A wrong loan with no active payment is cancelled with a reason, for good.

## Payments and the due list

A lender records a payment (amount and date; "Mark as paid" takes what the oldest unpaid instalment still owes) and can undo the latest payment. Each shows its figures first and records only if the loan has not changed since. Entries are never edited or deleted, and there is no payoff discount. The lender's Home screen lists instalments due today and overdue.

## Sign-in rules

- Borrowers type their lender's code, email and password. Lenders and the admin leave the code empty.
- 5 wrong passwords lock that login for 15 minutes; 20 failures from one address within 15 minutes lock the address for 15 minutes.
- A session lasts 12 hours. The cookie is `Secure`: browsers accept it on `http://localhost` (Safari does not), not on a LAN address over plain HTTP.

## Test run mode (invented data)

For trying the app without your own secret or data. It uses a fake secret and its own database under `test-run/.wrangler/`, both set in `test-run/wrangler.jsonc`.

```sh
npm run test-run:seed
npm run dev:test-run
```

The seed rebuilds that database, with invented loans dated around today and a lender with 55 borrowers, and prints the accounts with new passwords each time (stop the test run server first). The app is at http://localhost:5174. `node scripts/admin.mjs reset --test-run` works on it too. Never deploy with this config.

## Before any deployment

**Password hashing must be measured on a real Worker first** (CPU time of PBKDF2, `docs/data-model.md`, "Sign-in and passwords"). It has only run locally.

## Commands

| Command | Does |
| --- | --- |
| `npm run dev` | Web app and Worker with hot reload |
| `npm run dev:test-run` | The same with the fake secret and test data, port 5174 |
| `npm run test-run:seed` | Rebuild the test run database with invented accounts |
| `npm run admin -- reset` | Same as `node scripts/admin.mjs reset` (in PowerShell use the `node` form) |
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
scripts/       owner scripts: the admin account, test run data
test-run/      config of the test run mode (fake secret)
test/worker/   API and schema tests, run inside the Workers runtime
test/node/     applies the migration with wrangler; tests the web app's API client, page rules and form checks, and the admin script
docs/          loan rules, data model and calculation engine
```

## Known noise in `npm test`

- `uncaught exception ... internal error; reference = ...` logs, from the test that saves a loan without its seal (`test/worker/seal.test.ts`). The test expects that failure.
