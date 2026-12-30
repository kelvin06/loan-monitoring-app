# Data model and lender isolation

The schema is `migrations/0001_init.sql` (Cloudflare D1, which is SQLite). Money and role rules are in `loan-rules.md`; this page says how they are stored and how each lender's data is kept apart. It has run on local D1, not on remote D1 (see "Checked on D1").

Conventions: money in whole centavos, rates in basis points, dates as `YYYY-MM-DD` (Asia/Manila), `*_at` in Unix seconds (UTC). Every table is `STRICT`, so `1.5` and `'abc'` are refused in number columns. A value that converts without loss (`100.0`, `'100'`) is stored as the integer 100.

## Tables

| Table | Holds | Scope column | Changes allowed |
|---|---|---|---|
| `lenders` | code, name, status | `id` | name, status |
| `borrowers` | name, mobile, address | `lender_id` | name, mobile, address |
| `accounts` | one login: role, email, password hash | `lender_id` (empty for the admin) | email, password fields |
| `sessions` | token hash, expiry | through `account_id` | insert and delete only |
| `sign_in_throttle` | failure counters | none (hashed keys) | free |
| `lender_settings`, `lender_setting_fees` | prefill for new loans | `lender_id` | free while the lender is active |
| `loans` | the locked terms, amounts and dates | `lender_id` | none |
| `loan_fees` | each fee with its computed amount | `lender_id` | none |
| `instalments` | the saved schedule | `lender_id` | none |
| `loan_seals` | marks a loan as completely written | `lender_id` | none |
| `loan_events` | payments, payoffs, reversals, cancellation | `lender_id` | none |
| `audit_log` | who did what, when | `lender_id` (empty only for admin records) | none |

Exceptions to "every owned row has `lender_id`": the admin's account, `sessions` (belongs to an account), `sign_in_throttle`, and audit entries about the admin.

A borrower's name, mobile and address are on `borrowers`. The login email is only on `accounts`.

## What the database enforces

- **Cross-lender references:** child tables point at `(id, lender_id)` pairs, so a row of one lender cannot point at another's.
- **No history changes:** lenders, borrowers, accounts, loans, fees, instalments, seals, entries and audit rows cannot be deleted. Loan tables, entries and audit rows cannot be updated. `INSERT OR REPLACE`, `UPDATE OR REPLACE` and upserts that would overwrite a protected row are refused by triggers.
- **Complete loans:** a loan cannot be committed without its `loan_seals` row, and the seal is refused unless the instalment count, principal sum, fee count, fee sum, first due date and date order match the loan. After the seal no fee or instalment can be added.
- **Limits:** principal 100.00 to 1,000,000.00; loan amount up to 10,000,000.00; down payment below it; rate 0-2000 bp; term 1-60; penalty 0-2500 bp; grace 0-30; at most 10 fees, each above 0.00, percent 1-10000 bp and matching half-up rounding; fee total below principal (so money released is above 0.00); first due 1-60 days after release; semi-monthly days different and not both 28 or higher; no instalment with principal 0 or less or negative interest; release and entry dates not in the future; entry dates not before release.
- **Entry rules** (the schema still knows payoffs; the app no longer records them)**:** no entry after a cancellation; while a payoff is active the only entry allowed is its reversal; a payoff cannot be dated before an active payment; only a payment or payoff of the same loan can be reversed, once; a loan with active payments cannot be cancelled.
- **Duplicates:** `request_key` is unique per lender on borrowers, loans and entries, and unique on the `lenders` table.
- **Temporary passwords:** the must-change flag, the set time and the expiry cannot change unless the password hash changes with them.
- **Suspended lender:** every lender write is refused, its lender session is deleted and a new one cannot be created.

### What only the Worker checks

The database does not compute money. The Worker checks these with the calculation engine (`calculation-engine.md`); each entry route runs the engine's check before it writes:

- Schedule amounts and due dates follow the flat or diminishing rules.
- A payment is not above the total owed on its date; a backdated payment leaves no money without an instalment (U4).
- A payment is not dated before the latest active payment, and only that payment can be undone.
- Semi-monthly: the first due date is one of the two days, or a short month's last day standing for one (loan-rules.md question 5).
- Every borrower and lender gets a login: the database accepts one without, so the create batch must write both.
- The past-release-date warning, role checks, "temporary password must be changed", session expiry on each request, and lockout.

## Stored and derived

| Stored | Derived by replay, never stored |
|---|---|
| Terms, principal, down payment, fee total, money released | Penalties and whether one was charged |
| Each fee amount | Allocation of each payment, payoff cash and discount |
| Each instalment's due date, principal, interest | Unpaid amounts, instalment statuses |
| Each entry: date, cash, discount, reason, target | Total owed, next due, overdue amount |
| Cancellation (as an entry) | Loan status (Active, Fully paid, Cancelled), admin totals |

Total interest and principal balance come from the instalment rows.

**Replay.** Take the schedule and the active entries (payments and payoffs not undone by a reversal), ordered by `event_date` then `seq`. Before each entry, charge the penalty on every instalment whose due date plus grace days is before that date (once, on the unpaid principal and interest). A payment fills the oldest instalment first: penalty, interest, principal. A payoff first takes its discount from interest, then penalty, then principal, latest instalment first, then applies the cash oldest first. Finally charge penalties up to today. A cancelled loan accrues nothing.

## Writes

Each row below is one D1 `batch()`: all statements succeed or none do. Each includes its audit row. Rules for these batches:

- **An `UPDATE` that matches no row is not an error**, so the audit row would still be written (for example when a lender sends another lender's borrower id), and `audit_log.record_id` is not checked against the lender. Read the scoped row first, or write the audit row as `INSERT INTO audit_log (...) SELECT ... FROM borrowers WHERE id = ?1 AND lender_id = ?2`, so no scoped row means no audit row.
- **Never use `INSERT OR IGNORE`.** It silently drops a row that fails a `CHECK` (a zero payment, for example) and the batch carries on.
- **Audit values:** leave out `password_reset_at`, `must_change_password` and any other key containing `password`, `hash`, `salt` or `token`; the key filter aborts the whole batch.

New ids are picked up inside the batch by `request_key`, for example `(SELECT id FROM loans WHERE lender_id = ?1 AND request_key = ?2)`; `last_insert_rowid()` changes with every insert.

| Write | Statements in order |
|---|---|
| Create lender | `lenders`, `accounts`, `audit_log` |
| Create borrower | `borrowers`, `accounts`, `audit_log` |
| Create loan | `loans`, `loan_fees`, `instalments`, `loan_seals`, `audit_log` |
| Payment, undo, cancel | `loan_events`, `audit_log` |
| Save settings | upsert `lender_settings`, delete and insert `lender_setting_fees`, `audit_log` |
| Edit borrower or lender | `UPDATE`(s), `audit_log` |
| Reset or change password | `UPDATE accounts` (a trigger deletes sessions), `audit_log`, new session for a self change |

**Two writes at once.** A D1 batch does not abort when an `UPDATE` matches no rows, so nothing relies on that. The Worker reads the loan's entries, notes the highest `seq` (0 if none), replays, and inserts with that number plus one **as a bound value**. The database refuses any other number than the current highest plus one, so the second of two writes built on the same state fails and its whole batch rolls back. The Worker then reads again. Computing `seq` inside the `INSERT` would defeat this; a test must forbid it.

**Double submission.** The screen makes one `request_key` per form and resends the same one on retry. A repeat fails on the key; the Worker looks the key up and answers with the first result. For a repeated "create lender" or "create borrower" the temporary password cannot be shown again (only its hash is stored), so the screen offers to issue a new one.

Large schedules (up to 120 rows) can be inserted with one `INSERT ... SELECT ... FROM json_each(?)`.

## Isolation

D1 has no row-level security, so the Worker enforces it, in one place:

1. One middleware turns the session token into `ctx = {accountId, role, lenderId, borrowerId, mustChangePassword}` from `accounts` and `lenders`. It refuses expired sessions, and lender sessions of a suspended lender.
2. All SQL lives in one data module. Its functions take `ctx` first and use `ctx.lenderId` and `ctx.borrowerId`. No function accepts a lender or borrower id from the request, with one exception: the admin-only functions `lender.setStatus`, `lender.update` and `lender.resetPassword` take the id of the lender to act on, and each checks `ctx.role = 'admin'` first.
3. A record outside the scope returns the same "not found" answer as a record that does not exist.
4. Test (to build with the API): a table of every route, called as each role, as the other lender and as another borrower of the same lender, expecting refusal. A route missing from the table fails the test.

Example, borrower ledger:

```sql
SELECT ... FROM loans WHERE lender_id = :ctx_lender AND borrower_id = :ctx_borrower AND id = :loan;
```

## Operations by role

"L" means `lender_id = ctx.lenderId`; "B" adds `borrower_id = ctx.borrowerId`. Anyone not listed is refused. Signed out can only sign in.

| Action (loan-rules.md) | Operation | Who | Scope |
|---|---|---|---|
| Create a lender | `lender.create` | Admin | new lender |
| Suspend or reactivate | `lender.setStatus` | Admin | the named lender |
| Admin overview | `admin.overview` | Admin | all lenders, totals only |
| See borrower names or ledgers | `borrower.list`, `borrower.get`, `loan.ledger` | Lender; Borrower (own) | L; B. Admin refused |
| Create a borrower | `borrower.create` | Lender | L |
| View settings | `settings.get` | Lender | L |
| Change settings | `settings.save` | Lender | L |
| Create a loan | `loan.preview`, `loan.create` | Lender | L, borrower must be in L |
| View loan, schedule, ledger | `loan.list`, `loan.ledger` | Lender; Borrower | L; B |
| Record a payment | `payment.record` | Lender | L |
| Undo the latest payment | `entry.reverse` | Lender | L |
| Cancel a loan | `loan.cancel` | Lender | L |
| Change terms or dates | none exists | nobody | database refuses |
| Edit or delete a payment | none exists | nobody | database refuses |
| Delete a loan | none exists | nobody | database refuses |
| Discount or waive | none exists | nobody | the app records no payoff and no discount |

Account operations (from the data model spec):

| Operation | Who | Scope |
|---|---|---|
| `auth.signIn` | Signed out | lender code plus email, or email alone for lender and admin |
| `auth.signOut`, `auth.changePassword` | Admin, Lender, Borrower | own account |
| `borrower.update` | Lender | L |
| `borrower.resetPassword` | Lender | L; refused while suspended |
| `lender.update` | Admin | the named lender |
| `lender.resetPassword` | Admin | the named lender's account |
| `lender.self` | Lender | own lender: name, code, status, own `password_reset_at` |

Admin queries never select from `borrowers`, `loan_events` reasons or borrower accounts except to count. There is no audit log operation in version 1.

### Lender management, as built

The HTTP contract is in `src/shared/api.ts`. Every `/api/lenders` route is admin only and `/api/lender/self` lender only; another role gets 403 `forbidden`, whatever the id.

- The list shows the borrower count and `totals` (active loans, principal outstanding, overdue amount) as of today in Manila, or `totals: null` for a lender whose loans cannot be calculated. The answers to create, edit, suspend, reactivate and reset carry no totals.
- **Create:** name trimmed, 1 to 100 code points, at least one visible character, no control or text-direction (bidi) characters, duplicates allowed. Email as for the admin (ASCII, no spaces, at most 254), stored as typed. The request key is looked up before the email, so a repeat answers with the stored lender, marked already created, with no password and nothing written. A code already in use is drawn again.
- **Edit, suspend, reactivate:** saving what is already there succeeds and writes no audit row. A change of letter case alone is saved and audited and keeps the sessions. `lender.update` records old and new name and email, in one batch; its audit row is inserted before the updates so that it reads the old values.
- **Reset:** allowed on a suspended lender, which stays suspended. It also clears the lender's account lockout counter, not the source counter. It is recorded as `password.reset` on the account. Of two resets, the last one wins.

### Borrower management, as built

Every `/api/borrowers` route is lender only, on that lender's own borrowers; another role gets 403 `forbidden`, whatever the id or body. Another lender's borrower id answers the same 404 as a missing one, decided before the body is read. A suspended lender has no session, so it gets 401; if it is suspended while a write is on its way, the answer is 401 and nothing is written.

- **List and search:** a `POST` (with the Origin check), so no name or email is in a URL. The text is matched literally against name or email with `instr(lower(...))`, so only ASCII letters ignore case; at most 254 characters. Ordered by name ignoring case, then id; 50 per page with the total of all matches; a page past the end is empty.
- **Figures:** the loan count includes every loan. Total owed is the engine's total owed of the active loans as of today in Manila (interest not yet due and penalties included); paid and cancelled loans add nothing. A borrower with a loan that cannot be calculated has a total of `null`; other borrowers are not affected. The detail lists each loan's release date, principal, total owed, overdue amount and status, latest release first, read only.
- **Fields:** name as for a lender's; email ASCII as above, unique among the lender's borrowers ignoring case; mobile trimmed, 7 to 20 characters of digits, spaces, `+` and `-`, with at least 7 digits; address optional, trimmed, stored as `NULL` when empty or with nothing visible, one line, at most 200 characters, no control or bidi characters. No ID numbers are kept, and a borrower is never deleted.
- **Create:** as for a lender (request key looked up first, per lender; no password on a repeat).
- **Edit:** saving what is already there writes nothing. `borrower.update` records `{"fields": [...]}`, the names of the changed fields, and no values except the old and new email when the email changed. A new email (more than letter case) ends that borrower's sessions.
- **Reset:** ends that borrower's sessions, clears its login's lockout counter (not the source counter) and is recorded as `password.reset` on the account.

**Borrower responses** (`/api/my/*`) contain only: the lender's name, own name, own loans, fees, down payment, schedule, derived figures, payments (date, cash, undone mark, and where an active one went) and cancel date. Of people's details, only those two names are given: no lender code, email, mobile or address. (Sign-in and `/api/auth/me` also give the signed-in borrower their own email.) They never contain `reason`, `request_key`, `created_by` or other people's details.

**While a lender is suspended** its borrowers can sign in, view, change their own password and sign out. Penalties keep computing because they are derived. Borrowers cannot get a password reset until reactivation.

### Lender settings, as built

`GET` and `POST /api/settings` are lender only, always the signed-in lender's own; another role gets 403 `forbidden`, a suspended lender 401. The contract is in `src/shared/api.ts`, the limits and the fee name rule in `src/shared/settings.ts`.

- **Never saved:** the read answers `{"settings": null}`. There are no defaults, reading creates nothing, and there is no way back to this state after a save.
- **Values:** method `flat` or `diminishing`; monthly rate 0 to 2000 bp; penalty 0 to 2500 bp; grace 0 to 30 days; all required. The API takes whole numbers only; a fraction is refused, never rounded.
- **Fees:** 0 to 10, kept in the order sent. A fee is `fixed` with `amountCentavos` 1 to 99999999 (below the largest principal) or `percent` with `percentBp` 1 to 10000, never both. Percent fees that together leave nothing to release are accepted here and checked on the loan.
- **Fee name:** trimmed; 1 to 60 code points with something visible; no control, line-break or bidi characters and no half of a character; unique in the list. Names are compared ignoring letter case, invisible characters, how an accented letter is encoded (NFC) and extra or different spaces (`feeNameKey`); the name is stored as typed. A new loan uses the same rule.
- **Save:** replaces everything in one batch. `settings.save` (record type `settings`, record id the lender's) holds the full old and new values including fees; old is null the first time. Saving what is already there writes no audit row and keeps `updated_at`; the comparison is made inside the batch, so a double submission is recorded once. A change of fee order or of letter case alone is a change.
- **Loans:** saving settings touches no loan.

### Loans, as built

Every loan route is lender only, on that lender's own loans; another role gets 403 `forbidden`, a suspended lender 401. A new loan is made under its borrower (`POST /api/borrowers/:id/loans` and `.../preview`); the rest is under `/api/loans`. Another lender's borrower or loan id answers the same 404 as a missing one, decided before the body is read. The contract is in `src/shared/api.ts`.

- **Preview and create** take the same terms and give the same refusals. The Worker checks the shape of the request, then the fee rules of the settings, then `planLoan`. Only the terms are read: every amount of the schedule and the fees is computed by the engine, so nothing computed can be sent. Preview writes nothing.
- **Create** is one batch: `loans`, `loan_fees`, `instalments` (both from `json_each`), `loan_seals`, `audit_log`.
- **Double submission:** the request key is looked up before the terms are judged again. The same key with the same borrower and terms answers with the saved loan, marked already created. With anything different it answers 409 `request_key_conflict` with `error.loanId`, and writes nothing.
- **List:** a `POST`, so that no name is in a URL; search as for borrowers, 50 per page, latest release first, then latest saved. The status is derived, so with a status filter every matching loan is replayed before paging; without one only the page is.
- **Ledger:** stored terms, fees and schedule, the replayed figures, and every entry with its reason, reversed mark and allocation. It carries `asOf`, as do the loan list, the borrower list and detail, and the admin's lender list.
- **A loan that cannot be calculated:** the ledger shows the stored terms, schedule and entries with `figures: null`; the list shows `figures: null` and includes it only with no status filter; cancel answers 500 and writes nothing.
- **Cancel:** reason trimmed, 1 to 500 code points with something visible, no control or bidi characters except line breaks (stored as `\n`); dated today in Manila by the server; refused with an active payment or payoff. The request key is the entry's: a repeat on the same loan succeeds, a new key on a cancelled loan gets `loan_cancelled`, and a key used on another loan is a conflict.
- **Audit:** `loan.create` (record type `loan`) holds the money terms, dates and fees with their names, and no borrower name or contact. `loan.cancel` holds only the date; the reason stays on the loan entry.
- **Session or suspension ending during a write:** both writes are conditional on the asking session still existing, so they write nothing and answer 401.
- **Cost, not measured on a Worker:** the list reads every matching loan's head row on each request, and with a status filter replays all of them.

### Entries, as built

Lender only, on that lender's own loans, with the same 403, 401 and 404 answers as the loan routes. A payment and an undo each have a preview and a write under `/api/loans/:id`; the contract is in `src/shared/api.ts`, the rules in `src/worker/entries.ts`. There is no payoff or discount.

- **Preview** writes nothing, is judged by the same function as the write (same refusals) and answers the date, cash, allocation, total owed and status before and after, and the loan's highest `seq` (0 with no entry). A payment preview also answers the oldest unpaid instalment and what it owes on the date; without an amount it uses that ("Mark as paid").
- **Confirm** sends back that `seq`, and for a payment the date and amount shown. If the `seq` no longer matches, the answer is 409 `loan_changed` and nothing is written. The entry is inserted with `seq + 1` as a bound value.
- **Double submission:** the request key (shared with cancel, per lender) is looked up before anything is judged. The same key with the same loan, type and values answers with the ledger, writing nothing; anything else answers 409 `request_key_conflict` with `error.loanId`.
- **Date order and undo** are checked by the Worker, not the database: a payment dated before the latest active one is refused (`date_before_latest_payment`), and only the latest active payment can be undone (`not_latest_payment`). The `seq` guard keeps both true when two writes arrive at once.
- **Undo** takes no input and is dated today in Manila. The database asks every reversal for a reason, so a fixed text is stored. `created_by` and `created_at` say who and when.
- **Entry of another loan** on an undo answers 404 `not_found`.
- **A loan that cannot be calculated** answers 500 and nothing is written.
- **Audit:** `payment.record` and `entry.reverse` (record type `loan_event`, record id the entry) hold `date`, `cashCentavos` and `targetEntryId`, and nothing about the borrower.
- **Session or suspension ending during a write:** nothing is written and the answer is 401.

### Lender's due list, as built

`GET /api/lender/due` lists every instalment that is due today or overdue (grace days count as overdue) as of today in Manila, with what is unpaid including penalty and the loan's principal and release date, oldest due date first, and both totals. Paid instalments and cancelled loans are left out. A loan that cannot be calculated is named in `uncalculated` so that the screen can say so. It reads and replays every loan of the lender on each request (four queries, however many loans); not measured on a Worker.

### Borrower views, as built

`GET /api/my/loans` and `GET /api/my/loans/:id` are borrower only (another role gets 403 `forbidden`), on the signed-in borrower's own loans, scoped in SQL by `ctx.lenderId` and `ctx.borrowerId`. Another borrower's loan id, of the same or another lender, answers the same 404 as a missing one. Every other method answers 405. The contract is in `src/shared/api.ts`.

- **Figures** are worked out by the code that makes the lender's list and ledger, as of today in Manila. The response is then built field by field (`src/worker/myLoans.ts`), so a field added for the lender does not reach a borrower by itself. Reasons are not read from the database.
- **List:** every loan, cancelled ones included, latest release first, not paged. Three reads in one batch, however many loans.
- **Ledger:** terms, fees, schedule, figures, payments in the order entered and the cancel date. Reversal and cancel entries are not listed; an undone payment is marked and has no split.
- **A loan that cannot be calculated** has `figures: null`; the other loans are not affected.
- **A suspended lender's** borrowers read as before, with penalties still computing.

## Sign-in and passwords

- **Lender code:** 6 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (no I, L, O, 0, 1), generated by the system, matched ignoring case, never changed and never reused (lenders are never deleted). Shown to the admin and the lender.
- **Which account:** code filled means borrower: `WHERE lender_id = ? AND email = ? AND role = 'borrower'`. Code blank means lender or admin: `WHERE email = ? AND role IN ('admin','lender')`.
- **Email:** required, unique ignoring case (per lender for borrowers; together for lenders and admin). Only ASCII addresses without spaces are accepted, because SQLite ignores case only for ASCII. One login per lender and per borrower.
- **Hashing:** PBKDF2-HMAC-SHA256 through Web Crypto, random 16-byte salt per account, 100,000 iterations, stored per row (`hash_algorithm`, `hash_cost`) so it can be raised. **Unchecked:** the free plan's CPU time per request is small and this may not fit; from memory, Workers also caps PBKDF2 at 100,000 iterations, and common guidance for this algorithm is higher. Sign-in was built and run locally only. **Hashing was to be measured on a real Worker before deployment; the app was deployed without that measurement** (see known-issues.md). If it does not fit, the choice goes back to the user.
- **Pepper:** one secret, `APP_SECRET` (at least 32 characters; locally in `.dev.vars`), is never stored in the database. Two keys are derived from it with HMAC-SHA256, one for the pepper and one for lockout keys. PBKDF2 runs over HMAC-SHA256(pepper key, password), and `hash_algorithm` names this: `pbkdf2-sha256+hmac-sha256-pepper-v1`. **Losing or changing the secret breaks every password** and resets the lockout counters. A missing or short secret makes sign-in and password change fail closed.
- **Password rules:** 10 to 128 characters (code points), no other rules, not trimmed. A change needs the current password, voluntary or forced, and the new one must differ from it.
- **Unknown accounts:** when no account matches, verify the typed password against a fixed dummy hash with the same algorithm and cost, then give the same message, so response time does not show which emails exist.
- **Temporary password:** random, shown once to the creator, only its hash stored. `must_change_password = 1` and `temp_expires_at` 7 days later. Until changed, the only operations are change password and sign out. An expired one cannot open a session. Reissuing sets `password_reset_at`, which the lender can read for its own account.
- **Sessions:** random token in an HttpOnly, Secure, `SameSite=Lax` cookie; only its SHA-256 is stored. Every write, sign-in included, is refused unless its `Origin` header is the app's own, and no write uses `GET`. A session lasts 12 hours from sign-in (no sliding), or until the temporary password expires if that is sooner. All sessions of an account end on reset, password change, login email change; lender sessions also end on suspension.
- **Lockout:** 5 failures for one (lender code, email) lock that key for 15 minutes and expire on their own. Unknown accounts are counted the same way and get the same message. Per source: 20 failures from one source address in 15 minutes lock it for 15 minutes. Keys are stored as keyed hashes. Failures are counted within 15 minutes of the first one. A successful sign-in clears the account counter only, never the source counter. An IPv6 source is keyed on its /64. Each increment is one upsert, made before the password is verified, so parallel attempts are all counted; a correct password clears the account counter and takes back only its own attempt from the source counter. Wrong current passwords on a change count the same way. The source is `CF-Connecting-IP` only (locally a caller can set it); without it all callers share one bucket. A locked source stops adding to account counters.
- "This lender account is suspended" is shown only after a correct password.

## Admin account

The schema allows one admin account; it cannot be deleted or have its role changed. An owner-run script (to build with sign-in) creates it, and resets its password, through `wrangler d1 execute` (`scripts/admin.mjs`, local database only): it generates the password on the owner's machine, prints it once, sends only the hash, marks it temporary for 7 days, and writes an audit entry with no actor and no lender in the same batch. A reset also ends the admin's sessions and clears its lockout counter. No password, hash or key is committed. The migration creates no account.

## Audit log

Append-only: `at`, `actor_account_id`, `action`, `lender_id`, `record_type`, `record_id`, `old_values`, `new_values` (JSON, for edits). Actions: `admin.create`, `admin.reset`, `lender.create`, `lender.update`, `lender.suspend`, `lender.reactivate`, `borrower.create`, `borrower.update`, `password.reset`, `password.change`, `settings.save`, `loan.create`, `loan.cancel`, `payment.record`, `entry.reverse`.

JSON keys containing `password`, `hash`, `salt` or `token` are refused. This checks key names, not values, so the Worker must still build these values from a fixed field list. A borrower or lender account can only write entries under its own lender.

## Limits of this protection

- **"Totals only" does not stop an admin reset.** The admin can issue a lender a new temporary password, sign in as that lender and see everything. It is logged, and the lender sees when the password was last reset.
- A lender who issues a borrower's temporary password could use it to sign in as that borrower.
- There is no disable flag. A lender cuts a borrower's access by issuing a new temporary password and not handing it over.
- Whoever holds the Cloudflare account can read and alter the database, including dropping triggers.
- Isolation of reads depends on the Worker code; the database cannot filter reads.

## Screens

Every screen in the preview's `screens.md`:

| Screen | Data | Gap in the preview |
|---|---|---|
| Sign in | `lenders.code`, `accounts.email` | no lender code field |
| Lenders (admin) | `lenders.name`, `status`, `code`, lender email, replayed totals | code not shown |
| Add lender, Suspend | `lenders`, `accounts` | generated code and temporary password not shown |
| Lender home | replay of the lender's active loans | |
| Borrowers, Borrower detail | `borrowers`, `accounts.email`, loan count and list | no edit, no password reset |
| Add borrower | `borrowers`, `accounts` | temporary password not shown |
| Loans, Loan ledger | `loans`, `loan_fees`, `instalments`, `loan_events`, replay | |
| New loan, Review loan | `lender_settings`, `lender_setting_fees`; review is computed, not stored | |
| Mark as paid, Undo, Cancel | `loan_events` | |
| Settings | `lender_settings`, `lender_setting_fees` | own `password_reset_at` and lender code not shown |
| My loans, borrower ledger | own rows, lender name | |
| No access | none | |

Missing from the preview altogether: change password (including the forced first change), edit lender, edit borrower, reissue temporary password, and the sign-in messages for a locked account or source and for an expired temporary password. No screen needs data the schema lacks.

## Heavy reads

Lender home, loan lists and the admin overview need a replay per active loan. The admin overview reads all loans, instalments and entries in one batch (`data.ts`, `readLoanBooks`, amounts and dates only) and computes each lender's totals from them; the borrower count comes with the lender list. Totals: active loans (not cancelled and something owed), principal outstanding (unpaid principal of active loans) and overdue amount (unpaid principal, interest and penalties of overdue instalments). Suspended lenders are included.

**Unchecked:** whether this fits the free plan's CPU time and daily row-read limits as loans grow (`calculation-engine.md`, "Cost of the admin totals"). If it does not, add a derived summary table that can be rebuilt from the entries; that is a later change and is not in this schema.

## Checked on D1

The migration was first tested on local SQLite 3.37.2 through Python. It now also applies, unchanged, to **local** D1 (`wrangler d1 migrations apply --local`, wrangler 4.177.0), and `npm test` exercises its guards through the Worker's D1 binding (`@cloudflare/vitest-plugin` 1.13.2, the same runtime version as wrangler). Checked there: `STRICT` refusals, triggers with `BEGIN ... END` and `RAISE(ABORT)`, foreign keys on by default, the deferred seal foreign key and full rollback inside `batch()`, `json_each`, `json_tree`, `date('now', '+8 hours')` in triggers, `UPDATE OR REPLACE`, upserts and a stale `seq`.

Differences from the SQLite tests:

- When a deferred foreign key fails at commit (a loan without its seal), local D1 reports `internal error; reference = ...` instead of `FOREIGN KEY constraint failed`, and logs that the database object broke. Nothing is stored and later writes work. The Worker must not rely on that message. In the tests, `reset()` after this failure left earlier rows behind, so that case has its own file.
- D1 errors are prefixed `D1_ERROR:`. When several triggers apply to one refused row, only one message is reported.
- Not repeated on D1: the replay figures of the worked examples (they belong to the calculation engine), the query plans, the exhaustive list of limit edges and column-by-column bad types, and most "each guard on its own" cases.

## Still not checked

- Remote D1: nothing has run on a Cloudflare account.
- Limits: statement size, bound parameters, pattern length, row reads and writes, database size, CPU time.
- Behaviour of two batches sent at the same moment (they were run one after the other).
- Password hashing time on a real Worker (see "Sign-in and passwords"). Not yet done; the app is already deployed.
- Old `sign_in_throttle` rows are not cleaned up.
