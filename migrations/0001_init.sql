-- Loan app: initial schema for Cloudflare D1 (SQLite). Design notes: docs/data-model.md
-- Money is whole centavos, rates are whole basis points, dates are 'YYYY-MM-DD' (Asia/Manila),
-- *_at columns are Unix seconds (UTC). Foreign keys must be on.
-- Triggers named *_keep, *_no_replace and *_fixed protect history. INSERT OR REPLACE skips delete
-- triggers, so every protected table also refuses an insert that collides with an existing row.

---------------------------------------------------------------------------------------------------
-- Lenders, borrowers, accounts
---------------------------------------------------------------------------------------------------

CREATE TABLE lenders (
  id          INTEGER PRIMARY KEY CHECK (id > 0),
  code        TEXT    NOT NULL COLLATE NOCASE UNIQUE
                      CHECK (length(code) = 6 AND code NOT GLOB '*[^A-HJKMNP-Z2-9]*'),
  name        TEXT    NOT NULL CHECK (length(trim(name)) > 0),
  status      TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  request_key TEXT    NOT NULL UNIQUE CHECK (length(request_key) BETWEEN 8 AND 64),
  created_at  INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER))
) STRICT;

CREATE TABLE borrowers (
  id          INTEGER PRIMARY KEY CHECK (id > 0),
  lender_id   INTEGER NOT NULL REFERENCES lenders (id),
  name        TEXT    NOT NULL CHECK (length(trim(name)) > 0),
  mobile      TEXT    NOT NULL CHECK (length(trim(mobile)) > 0),
  address     TEXT,
  request_key TEXT    NOT NULL CHECK (length(request_key) BETWEEN 8 AND 64),
  created_at  INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  UNIQUE (id, lender_id),
  UNIQUE (lender_id, request_key)
) STRICT;

-- One row per login. The login email is stored here only.
CREATE TABLE accounts (
  id                   INTEGER PRIMARY KEY CHECK (id > 0),
  role                 TEXT    NOT NULL CHECK (role IN ('admin', 'lender', 'borrower')),
  lender_id            INTEGER REFERENCES lenders (id),
  borrower_id          INTEGER UNIQUE,
  email                TEXT    NOT NULL COLLATE NOCASE
                               CHECK (email LIKE '_%@_%' AND instr(email, ' ') = 0
                                      AND email NOT GLOB '*[^!-~]*'),
  password_hash        TEXT    NOT NULL CHECK (length(password_hash) >= 32),
  password_salt        TEXT    NOT NULL CHECK (length(password_salt) >= 16),
  hash_algorithm       TEXT    NOT NULL CHECK (length(hash_algorithm) > 0),
  hash_cost            INTEGER NOT NULL CHECK (hash_cost > 0),
  must_change_password INTEGER NOT NULL CHECK (must_change_password IN (0, 1)),
  temp_expires_at      INTEGER,
  password_set_at      INTEGER NOT NULL,
  password_reset_at    INTEGER,          -- last time someone else issued a temporary password
  created_at           INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  UNIQUE (id, lender_id),
  FOREIGN KEY (borrower_id, lender_id) REFERENCES borrowers (id, lender_id),
  CHECK ((role = 'admin'    AND lender_id IS NULL     AND borrower_id IS NULL)
      OR (role = 'lender'   AND lender_id IS NOT NULL AND borrower_id IS NULL)
      OR (role = 'borrower' AND lender_id IS NOT NULL AND borrower_id IS NOT NULL)),
  CHECK ((must_change_password = 1 AND temp_expires_at IS NOT NULL
          AND temp_expires_at = password_set_at + 604800)
      OR (must_change_password = 0 AND temp_expires_at IS NULL))
) STRICT;

CREATE UNIQUE INDEX accounts_one_admin ON accounts (role) WHERE role = 'admin';
CREATE UNIQUE INDEX accounts_one_per_lender ON accounts (lender_id) WHERE role = 'lender';
CREATE UNIQUE INDEX accounts_staff_email ON accounts (email) WHERE role IN ('admin', 'lender');
CREATE UNIQUE INDEX accounts_borrower_email ON accounts (lender_id, email) WHERE role = 'borrower';

---------------------------------------------------------------------------------------------------
-- Sign-in
---------------------------------------------------------------------------------------------------

CREATE TABLE sessions (
  id         INTEGER PRIMARY KEY CHECK (id > 0),
  account_id INTEGER NOT NULL REFERENCES accounts (id),
  token_hash TEXT    NOT NULL UNIQUE CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  expires_at INTEGER NOT NULL,
  CHECK (expires_at > created_at)
) STRICT;
CREATE INDEX sessions_account ON sessions (account_id);

-- Keyed by a hash of (lender code + email) or of the source, so unknown accounts lock the same way.
CREATE TABLE sign_in_throttle (
  key_hash         TEXT    NOT NULL CHECK (length(key_hash) = 64),
  kind             TEXT    NOT NULL CHECK (kind IN ('account', 'source')),
  failures         INTEGER NOT NULL CHECK (failures >= 0),
  first_failure_at INTEGER NOT NULL,
  locked_until     INTEGER,
  PRIMARY KEY (kind, key_hash)
) STRICT;

---------------------------------------------------------------------------------------------------
-- Lender settings (prefill only; loans copy what they use)
---------------------------------------------------------------------------------------------------

CREATE TABLE lender_settings (
  lender_id  INTEGER NOT NULL PRIMARY KEY REFERENCES lenders (id),
  method     TEXT    NOT NULL CHECK (method IN ('flat', 'diminishing')),
  rate_bp    INTEGER NOT NULL CHECK (rate_bp BETWEEN 0 AND 2000),
  penalty_bp INTEGER NOT NULL CHECK (penalty_bp BETWEEN 0 AND 2500),
  grace_days INTEGER NOT NULL CHECK (grace_days BETWEEN 0 AND 30),
  updated_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER))
) STRICT, WITHOUT ROWID;  -- WITHOUT ROWID: a missing lender_id is refused instead of numbered

CREATE TABLE lender_setting_fees (
  lender_id       INTEGER NOT NULL REFERENCES lender_settings (lender_id),
  position        INTEGER NOT NULL CHECK (position BETWEEN 1 AND 10),
  name            TEXT    NOT NULL CHECK (length(trim(name)) > 0),
  kind            TEXT    NOT NULL CHECK (kind IN ('fixed', 'percent')),
  amount_centavos INTEGER,
  percent_bp      INTEGER,
  PRIMARY KEY (lender_id, position),
  CHECK ((kind = 'fixed' AND amount_centavos IS NOT NULL AND amount_centavos > 0 AND percent_bp IS NULL)
      OR (kind = 'percent' AND percent_bp IS NOT NULL AND percent_bp BETWEEN 1 AND 10000
          AND amount_centavos IS NULL))
) STRICT;

---------------------------------------------------------------------------------------------------
-- Loans: terms, fees and schedule are written once, in one batch, and closed by loan_seals
---------------------------------------------------------------------------------------------------

CREATE TABLE loans (
  id                      INTEGER PRIMARY KEY CHECK (id > 0),
  lender_id               INTEGER NOT NULL REFERENCES lenders (id),
  borrower_id             INTEGER NOT NULL,
  request_key             TEXT    NOT NULL CHECK (length(request_key) BETWEEN 8 AND 64),
  loan_amount_centavos    INTEGER NOT NULL CHECK (loan_amount_centavos BETWEEN 1 AND 1000000000),
  down_payment_centavos   INTEGER NOT NULL CHECK (down_payment_centavos >= 0),
  principal_centavos      INTEGER NOT NULL CHECK (principal_centavos BETWEEN 10000 AND 100000000),
  fee_count               INTEGER NOT NULL CHECK (fee_count BETWEEN 0 AND 10),
  fee_total_centavos      INTEGER NOT NULL CHECK (fee_total_centavos >= 0),
  money_released_centavos INTEGER NOT NULL CHECK (money_released_centavos > 0),
  rate_bp                 INTEGER NOT NULL CHECK (rate_bp BETWEEN 0 AND 2000),
  term_months             INTEGER NOT NULL CHECK (term_months BETWEEN 1 AND 60),
  method                  TEXT    NOT NULL CHECK (method IN ('flat', 'diminishing')),
  schedule_type           TEXT    NOT NULL CHECK (schedule_type IN ('monthly', 'semi_monthly')),
  due_day_1               INTEGER,
  due_day_2               INTEGER,
  instalment_count        INTEGER NOT NULL,
  release_date            TEXT    NOT NULL CHECK (date(julianday(release_date)) IS release_date),
  first_due_date          TEXT    NOT NULL CHECK (date(julianday(first_due_date)) IS first_due_date),
  penalty_bp              INTEGER NOT NULL CHECK (penalty_bp BETWEEN 0 AND 2500),
  grace_days              INTEGER NOT NULL CHECK (grace_days BETWEEN 0 AND 30),
  created_by              INTEGER NOT NULL,
  created_at              INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  UNIQUE (id, lender_id),
  UNIQUE (lender_id, request_key),
  FOREIGN KEY (borrower_id, lender_id) REFERENCES borrowers (id, lender_id),
  FOREIGN KEY (created_by, lender_id) REFERENCES accounts (id, lender_id),
  -- A loan cannot be committed without its seal, so a half-written loan cannot exist.
  FOREIGN KEY (id) REFERENCES loan_seals (loan_id) DEFERRABLE INITIALLY DEFERRED,
  CHECK (down_payment_centavos < loan_amount_centavos),
  CHECK (principal_centavos = loan_amount_centavos - down_payment_centavos),
  CHECK (fee_total_centavos < principal_centavos),
  CHECK (money_released_centavos = principal_centavos - fee_total_centavos),
  CHECK (julianday(first_due_date) - julianday(release_date) BETWEEN 1 AND 60),
  CHECK (instalment_count = term_months * CASE schedule_type WHEN 'monthly' THEN 1 ELSE 2 END),
  CHECK ((schedule_type = 'monthly' AND due_day_1 IS NULL AND due_day_2 IS NULL)
      OR (schedule_type = 'semi_monthly' AND due_day_1 IS NOT NULL AND due_day_2 IS NOT NULL
          AND due_day_1 BETWEEN 1 AND 27 AND due_day_2 BETWEEN 2 AND 31 AND due_day_1 < due_day_2))
) STRICT;
CREATE INDEX loans_lender_borrower ON loans (lender_id, borrower_id);

CREATE TABLE loan_fees (
  id              INTEGER PRIMARY KEY CHECK (id > 0),
  lender_id       INTEGER NOT NULL,
  loan_id         INTEGER NOT NULL,
  position        INTEGER NOT NULL CHECK (position BETWEEN 1 AND 10),
  name            TEXT    NOT NULL CHECK (length(trim(name)) > 0),
  kind            TEXT    NOT NULL CHECK (kind IN ('fixed', 'percent')),
  percent_bp      INTEGER,
  amount_centavos INTEGER NOT NULL CHECK (amount_centavos > 0),
  UNIQUE (loan_id, position),
  FOREIGN KEY (loan_id, lender_id) REFERENCES loans (id, lender_id),
  CHECK ((kind = 'fixed' AND percent_bp IS NULL)
      OR (kind = 'percent' AND percent_bp IS NOT NULL AND percent_bp BETWEEN 1 AND 10000))
) STRICT;
CREATE INDEX loan_fees_scope ON loan_fees (lender_id, loan_id, position);

CREATE TABLE instalments (
  id                 INTEGER PRIMARY KEY CHECK (id > 0),
  lender_id          INTEGER NOT NULL,
  loan_id            INTEGER NOT NULL,
  number             INTEGER NOT NULL CHECK (number BETWEEN 1 AND 120),
  due_date           TEXT    NOT NULL CHECK (date(julianday(due_date)) IS due_date),
  principal_centavos INTEGER NOT NULL CHECK (principal_centavos > 0),
  interest_centavos  INTEGER NOT NULL CHECK (interest_centavos >= 0),
  UNIQUE (loan_id, number),
  FOREIGN KEY (loan_id, lender_id) REFERENCES loans (id, lender_id)
) STRICT;
CREATE INDEX instalments_scope ON instalments (lender_id, loan_id, number);
CREATE INDEX instalments_due ON instalments (lender_id, due_date);

CREATE TABLE loan_seals (
  loan_id   INTEGER PRIMARY KEY,
  lender_id INTEGER NOT NULL,
  FOREIGN KEY (loan_id, lender_id) REFERENCES loans (id, lender_id)
) STRICT;

---------------------------------------------------------------------------------------------------
-- Money history: payments, payoffs, reversals and cancellation, append-only
---------------------------------------------------------------------------------------------------

CREATE TABLE loan_events (
  id                INTEGER PRIMARY KEY CHECK (id > 0),
  lender_id         INTEGER NOT NULL,
  loan_id           INTEGER NOT NULL REFERENCES loan_seals (loan_id),
  seq               INTEGER NOT NULL CHECK (seq >= 1),   -- entry order within the loan
  type              TEXT    NOT NULL CHECK (type IN ('payment', 'payoff', 'reversal', 'cancel')),
  event_date        TEXT    NOT NULL CHECK (date(julianday(event_date)) IS event_date),
  cash_centavos     INTEGER NOT NULL DEFAULT 0 CHECK (cash_centavos >= 0),
  discount_centavos INTEGER NOT NULL DEFAULT 0 CHECK (discount_centavos >= 0),
  reason            TEXT,
  target_event_id   INTEGER,                             -- the entry a reversal undoes
  request_key       TEXT    NOT NULL CHECK (length(request_key) BETWEEN 8 AND 64),
  created_by        INTEGER NOT NULL,
  created_at        INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  UNIQUE (id, loan_id, lender_id),
  UNIQUE (loan_id, seq),
  UNIQUE (lender_id, request_key),
  FOREIGN KEY (loan_id, lender_id) REFERENCES loans (id, lender_id),
  FOREIGN KEY (target_event_id, loan_id, lender_id) REFERENCES loan_events (id, loan_id, lender_id),
  FOREIGN KEY (created_by, lender_id) REFERENCES accounts (id, lender_id),
  CHECK ((type = 'reversal') = (target_event_id IS NOT NULL)),
  CHECK (type <> 'payment'  OR (cash_centavos > 0 AND discount_centavos = 0)),
  CHECK (type <> 'payoff'   OR cash_centavos > 0 OR discount_centavos > 0),
  CHECK (type NOT IN ('reversal', 'cancel') OR (cash_centavos = 0 AND discount_centavos = 0)),
  CHECK ((type NOT IN ('reversal', 'cancel') AND discount_centavos = 0)
         OR (reason IS NOT NULL AND length(trim(reason)) > 0))
) STRICT;
CREATE INDEX loan_events_scope ON loan_events (lender_id, loan_id, seq);
CREATE UNIQUE INDEX loan_events_one_reversal ON loan_events (target_event_id) WHERE target_event_id IS NOT NULL;

---------------------------------------------------------------------------------------------------
-- Audit log, append-only
---------------------------------------------------------------------------------------------------

CREATE TABLE audit_log (
  id               INTEGER PRIMARY KEY CHECK (id > 0),
  at               INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  actor_account_id INTEGER REFERENCES accounts (id),       -- empty only for the owner-run admin script
  action           TEXT    NOT NULL CHECK (length(action) > 0),
  lender_id        INTEGER REFERENCES lenders (id),
  record_type      TEXT    NOT NULL CHECK (record_type IN
                     ('admin', 'lender', 'borrower', 'account', 'settings', 'loan', 'loan_event')),
  record_id        INTEGER NOT NULL,
  old_values       TEXT    CHECK (old_values IS NULL OR json_valid(old_values)),
  new_values       TEXT    CHECK (new_values IS NULL OR json_valid(new_values)),
  CHECK ((lender_id IS NULL) = (record_type = 'admin')),
  CHECK (actor_account_id IS NOT NULL OR record_type = 'admin')
) STRICT;
CREATE INDEX audit_log_lender ON audit_log (lender_id, at);

---------------------------------------------------------------------------------------------------
-- Protect lenders, borrowers and accounts
---------------------------------------------------------------------------------------------------

CREATE TRIGGER lenders_no_replace BEFORE INSERT ON lenders
WHEN EXISTS (SELECT 1 FROM lenders WHERE id = NEW.id OR code = NEW.code OR request_key = NEW.request_key)
BEGIN SELECT RAISE(ABORT, 'lender already exists'); END;

CREATE TRIGGER lenders_fixed BEFORE UPDATE ON lenders
WHEN NEW.id IS NOT OLD.id OR NEW.code IS NOT OLD.code COLLATE BINARY
  OR NEW.request_key IS NOT OLD.request_key OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT, 'lender id and code cannot change'); END;

CREATE TRIGGER lenders_keep BEFORE DELETE ON lenders
BEGIN SELECT RAISE(ABORT, 'lenders are never deleted'); END;

CREATE TRIGGER lenders_suspend_ends_sessions AFTER UPDATE OF status ON lenders
WHEN NEW.status = 'suspended'
BEGIN
  DELETE FROM sessions WHERE account_id IN
    (SELECT id FROM accounts WHERE lender_id = NEW.id AND role = 'lender');
END;

CREATE TRIGGER borrowers_no_replace BEFORE INSERT ON borrowers
WHEN EXISTS (SELECT 1 FROM borrowers WHERE id = NEW.id)
  OR EXISTS (SELECT 1 FROM borrowers WHERE lender_id = NEW.lender_id AND request_key = NEW.request_key)
BEGIN SELECT RAISE(ABORT, 'borrower already exists'); END;

CREATE TRIGGER borrowers_fixed BEFORE UPDATE ON borrowers
WHEN NEW.id IS NOT OLD.id OR NEW.lender_id IS NOT OLD.lender_id
  OR NEW.request_key IS NOT OLD.request_key OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT, 'borrower cannot be moved'); END;

CREATE TRIGGER borrowers_keep BEFORE DELETE ON borrowers
BEGIN SELECT RAISE(ABORT, 'borrowers are never deleted'); END;

CREATE TRIGGER accounts_no_replace BEFORE INSERT ON accounts
WHEN EXISTS (SELECT 1 FROM accounts WHERE id = NEW.id)
  OR EXISTS (SELECT 1 FROM accounts WHERE borrower_id = NEW.borrower_id)
  OR (NEW.role = 'admin' AND EXISTS (SELECT 1 FROM accounts WHERE role = 'admin'))
  OR (NEW.role = 'lender' AND EXISTS (SELECT 1 FROM accounts WHERE role = 'lender' AND lender_id = NEW.lender_id))
  OR (NEW.role IN ('admin', 'lender')
      AND EXISTS (SELECT 1 FROM accounts WHERE role IN ('admin', 'lender') AND email = NEW.email))
  OR (NEW.role = 'borrower'
      AND EXISTS (SELECT 1 FROM accounts WHERE role = 'borrower' AND lender_id = NEW.lender_id AND email = NEW.email))
BEGIN SELECT RAISE(ABORT, 'account or email already exists'); END;

CREATE TRIGGER accounts_email_no_replace BEFORE UPDATE OF email ON accounts
WHEN EXISTS (SELECT 1 FROM accounts WHERE id <> OLD.id AND email = NEW.email
             AND ((OLD.role IN ('admin', 'lender') AND role IN ('admin', 'lender'))
               OR (OLD.role = 'borrower' AND role = 'borrower' AND lender_id = OLD.lender_id)))
BEGIN SELECT RAISE(ABORT, 'email already used'); END;

CREATE TRIGGER accounts_fixed BEFORE UPDATE ON accounts
WHEN NEW.id IS NOT OLD.id OR NEW.role IS NOT OLD.role OR NEW.lender_id IS NOT OLD.lender_id
  OR NEW.borrower_id IS NOT OLD.borrower_id OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT, 'account owner and role cannot change'); END;

CREATE TRIGGER accounts_keep BEFORE DELETE ON accounts
BEGIN SELECT RAISE(ABORT, 'accounts are never deleted'); END;

CREATE TRIGGER accounts_new_is_temporary BEFORE INSERT ON accounts
WHEN NEW.role <> 'admin' AND NEW.must_change_password <> 1
BEGIN SELECT RAISE(ABORT, 'a new account starts with a temporary password'); END;

-- A temporary password cannot be made permanent or given more time without a new password.
CREATE TRIGGER accounts_temporary_needs_new_password BEFORE UPDATE ON accounts
WHEN NEW.password_hash IS OLD.password_hash
  AND (NEW.must_change_password IS NOT OLD.must_change_password
    OR NEW.password_set_at IS NOT OLD.password_set_at
    OR NEW.temp_expires_at IS NOT OLD.temp_expires_at)
BEGIN SELECT RAISE(ABORT, 'needs a new password'); END;

CREATE TRIGGER accounts_change_ends_sessions AFTER UPDATE ON accounts
WHEN NEW.password_hash IS NOT OLD.password_hash OR NEW.password_salt IS NOT OLD.password_salt
  OR NEW.email <> OLD.email
BEGIN DELETE FROM sessions WHERE account_id = NEW.id; END;

CREATE TRIGGER sessions_allowed BEFORE INSERT ON sessions
WHEN EXISTS (SELECT 1 FROM accounts a JOIN lenders l ON l.id = a.lender_id
             WHERE a.id = NEW.account_id AND a.role = 'lender' AND l.status = 'suspended')
  OR EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND must_change_password = 1
             AND temp_expires_at <= CAST(strftime('%s', 'now') AS INTEGER))
BEGIN SELECT RAISE(ABORT, 'this account cannot sign in'); END;

CREATE TRIGGER sessions_fixed BEFORE UPDATE ON sessions
BEGIN SELECT RAISE(ABORT, 'sessions are replaced, not edited'); END;

---------------------------------------------------------------------------------------------------
-- A suspended lender writes nothing (borrowers may still change their own password)
---------------------------------------------------------------------------------------------------

CREATE TRIGGER suspended_borrowers_insert BEFORE INSERT ON borrowers
WHEN EXISTS (SELECT 1 FROM lenders WHERE id = NEW.lender_id AND status = 'suspended')
BEGIN SELECT RAISE(ABORT, 'lender is suspended'); END;

CREATE TRIGGER suspended_borrowers_update BEFORE UPDATE ON borrowers
WHEN EXISTS (SELECT 1 FROM lenders WHERE id = OLD.lender_id AND status = 'suspended')
BEGIN SELECT RAISE(ABORT, 'lender is suspended'); END;

CREATE TRIGGER suspended_borrower_account_insert BEFORE INSERT ON accounts
WHEN NEW.role = 'borrower' AND EXISTS (SELECT 1 FROM lenders WHERE id = NEW.lender_id AND status = 'suspended')
BEGIN SELECT RAISE(ABORT, 'lender is suspended'); END;

CREATE TRIGGER suspended_borrower_account_update BEFORE UPDATE ON accounts
WHEN OLD.role = 'borrower'
  AND (NEW.email <> OLD.email OR (NEW.password_hash IS NOT OLD.password_hash AND NEW.must_change_password = 1))
  AND EXISTS (SELECT 1 FROM lenders WHERE id = OLD.lender_id AND status = 'suspended')
BEGIN SELECT RAISE(ABORT, 'lender is suspended'); END;

CREATE TRIGGER suspended_settings_insert BEFORE INSERT ON lender_settings
WHEN EXISTS (SELECT 1 FROM lenders WHERE id = NEW.lender_id AND status = 'suspended')
BEGIN SELECT RAISE(ABORT, 'lender is suspended'); END;

CREATE TRIGGER suspended_settings_update BEFORE UPDATE ON lender_settings
WHEN EXISTS (SELECT 1 FROM lenders WHERE id = OLD.lender_id AND status = 'suspended')
BEGIN SELECT RAISE(ABORT, 'lender is suspended'); END;

CREATE TRIGGER suspended_settings_delete BEFORE DELETE ON lender_settings
WHEN EXISTS (SELECT 1 FROM lenders WHERE id = OLD.lender_id AND status = 'suspended')
BEGIN SELECT RAISE(ABORT, 'lender is suspended'); END;

CREATE TRIGGER suspended_setting_fees_insert BEFORE INSERT ON lender_setting_fees
WHEN EXISTS (SELECT 1 FROM lenders WHERE id = NEW.lender_id AND status = 'suspended')
BEGIN SELECT RAISE(ABORT, 'lender is suspended'); END;

CREATE TRIGGER suspended_setting_fees_update BEFORE UPDATE ON lender_setting_fees
WHEN EXISTS (SELECT 1 FROM lenders WHERE id = OLD.lender_id AND status = 'suspended')
BEGIN SELECT RAISE(ABORT, 'lender is suspended'); END;

CREATE TRIGGER suspended_setting_fees_delete BEFORE DELETE ON lender_setting_fees
WHEN EXISTS (SELECT 1 FROM lenders WHERE id = OLD.lender_id AND status = 'suspended')
BEGIN SELECT RAISE(ABORT, 'lender is suspended'); END;

CREATE TRIGGER suspended_loans_insert BEFORE INSERT ON loans
WHEN EXISTS (SELECT 1 FROM lenders WHERE id = NEW.lender_id AND status = 'suspended')
BEGIN SELECT RAISE(ABORT, 'lender is suspended'); END;

CREATE TRIGGER suspended_events_insert BEFORE INSERT ON loan_events
WHEN EXISTS (SELECT 1 FROM lenders WHERE id = NEW.lender_id AND status = 'suspended')
BEGIN SELECT RAISE(ABORT, 'lender is suspended'); END;

CREATE TRIGGER settings_owner_fixed BEFORE UPDATE ON lender_settings
WHEN NEW.lender_id IS NOT OLD.lender_id
BEGIN SELECT RAISE(ABORT, 'settings cannot be moved'); END;

CREATE TRIGGER setting_fees_owner_fixed BEFORE UPDATE ON lender_setting_fees
WHEN NEW.lender_id IS NOT OLD.lender_id
BEGIN SELECT RAISE(ABORT, 'settings cannot be moved'); END;

---------------------------------------------------------------------------------------------------
-- Loans are written once
---------------------------------------------------------------------------------------------------

CREATE TRIGGER loans_no_replace BEFORE INSERT ON loans
WHEN EXISTS (SELECT 1 FROM loans WHERE id = NEW.id)
  OR EXISTS (SELECT 1 FROM loans WHERE lender_id = NEW.lender_id AND request_key = NEW.request_key)
BEGIN SELECT RAISE(ABORT, 'loan already exists'); END;

CREATE TRIGGER loans_rules BEFORE INSERT ON loans
WHEN NEW.release_date > date('now', '+8 hours')
  OR NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.created_by AND role = 'lender' AND lender_id = NEW.lender_id)
BEGIN SELECT RAISE(ABORT, 'release date in the future, or not entered by this lender'); END;

CREATE TRIGGER loans_fixed BEFORE UPDATE ON loans
BEGIN SELECT RAISE(ABORT, 'loan terms are locked'); END;

CREATE TRIGGER loans_keep BEFORE DELETE ON loans
BEGIN SELECT RAISE(ABORT, 'loans are never deleted'); END;

CREATE TRIGGER loan_fees_no_replace BEFORE INSERT ON loan_fees
WHEN EXISTS (SELECT 1 FROM loan_fees WHERE id = NEW.id)
  OR EXISTS (SELECT 1 FROM loan_fees WHERE loan_id = NEW.loan_id AND position = NEW.position)
BEGIN SELECT RAISE(ABORT, 'fee already exists'); END;

CREATE TRIGGER loan_fees_open BEFORE INSERT ON loan_fees
WHEN EXISTS (SELECT 1 FROM loan_seals WHERE loan_id = NEW.loan_id)
BEGIN SELECT RAISE(ABORT, 'loan is already saved'); END;

CREATE TRIGGER loan_fees_percent BEFORE INSERT ON loan_fees
WHEN NEW.kind = 'percent' AND NEW.amount_centavos IS NOT
  (SELECT (principal_centavos * NEW.percent_bp + 5000) / 10000 FROM loans WHERE id = NEW.loan_id)
BEGIN SELECT RAISE(ABORT, 'percent fee does not match the principal'); END;

CREATE TRIGGER loan_fees_fixed BEFORE UPDATE ON loan_fees
BEGIN SELECT RAISE(ABORT, 'loan fees are locked'); END;

CREATE TRIGGER loan_fees_keep BEFORE DELETE ON loan_fees
BEGIN SELECT RAISE(ABORT, 'loan fees are never deleted'); END;

CREATE TRIGGER instalments_no_replace BEFORE INSERT ON instalments
WHEN EXISTS (SELECT 1 FROM instalments WHERE id = NEW.id)
  OR EXISTS (SELECT 1 FROM instalments WHERE loan_id = NEW.loan_id AND number = NEW.number)
BEGIN SELECT RAISE(ABORT, 'instalment already exists'); END;

CREATE TRIGGER instalments_open BEFORE INSERT ON instalments
WHEN EXISTS (SELECT 1 FROM loan_seals WHERE loan_id = NEW.loan_id)
BEGIN SELECT RAISE(ABORT, 'loan is already saved'); END;

CREATE TRIGGER instalments_fixed BEFORE UPDATE ON instalments
BEGIN SELECT RAISE(ABORT, 'the schedule is locked'); END;

CREATE TRIGGER instalments_keep BEFORE DELETE ON instalments
BEGIN SELECT RAISE(ABORT, 'instalments are never deleted'); END;

CREATE TRIGGER loan_seals_no_replace BEFORE INSERT ON loan_seals
WHEN EXISTS (SELECT 1 FROM loan_seals WHERE loan_id = NEW.loan_id)
BEGIN SELECT RAISE(ABORT, 'loan is already saved'); END;

-- The schedule and fees must add up to the loan before it can be saved.
CREATE TRIGGER loan_seals_complete BEFORE INSERT ON loan_seals
WHEN NOT EXISTS (
  SELECT 1 FROM loans l WHERE l.id = NEW.loan_id AND l.lender_id = NEW.lender_id
    AND l.instalment_count = (SELECT count(*) FROM instalments i WHERE i.loan_id = l.id AND i.number <= l.instalment_count)
    AND l.instalment_count = (SELECT count(*) FROM instalments i WHERE i.loan_id = l.id)
    AND l.principal_centavos = (SELECT sum(i.principal_centavos) FROM instalments i WHERE i.loan_id = l.id)
    AND l.first_due_date = (SELECT i.due_date FROM instalments i WHERE i.loan_id = l.id AND i.number = 1)
    AND l.fee_count = (SELECT count(*) FROM loan_fees f WHERE f.loan_id = l.id)
    AND l.fee_total_centavos = (SELECT coalesce(sum(f.amount_centavos), 0) FROM loan_fees f WHERE f.loan_id = l.id)
    AND NOT EXISTS (SELECT 1 FROM instalments a JOIN instalments b ON b.loan_id = a.loan_id AND b.number = a.number + 1
                    WHERE a.loan_id = l.id AND b.due_date <= a.due_date)
)
BEGIN SELECT RAISE(ABORT, 'schedule or fees do not match the loan'); END;

CREATE TRIGGER loan_seals_fixed BEFORE UPDATE ON loan_seals
BEGIN SELECT RAISE(ABORT, 'loan is locked'); END;

CREATE TRIGGER loan_seals_keep BEFORE DELETE ON loan_seals
BEGIN SELECT RAISE(ABORT, 'loans are never deleted'); END;

---------------------------------------------------------------------------------------------------
-- Money history rules. "Active" means not undone by a reversal.
---------------------------------------------------------------------------------------------------

CREATE TRIGGER events_no_replace BEFORE INSERT ON loan_events
WHEN EXISTS (SELECT 1 FROM loan_events WHERE id = NEW.id)
  OR EXISTS (SELECT 1 FROM loan_events WHERE lender_id = NEW.lender_id AND request_key = NEW.request_key)
  OR EXISTS (SELECT 1 FROM loan_events WHERE target_event_id = NEW.target_event_id)
BEGIN SELECT RAISE(ABORT, 'entry already recorded'); END;

-- The writer sends the number it read plus one, so two writes built on the same state cannot both land.
CREATE TRIGGER events_in_order BEFORE INSERT ON loan_events
WHEN NEW.seq IS NOT (SELECT coalesce(max(seq), 0) + 1 FROM loan_events WHERE loan_id = NEW.loan_id)
BEGIN SELECT RAISE(ABORT, 'the loan changed; read it again'); END;

CREATE TRIGGER events_by_lender BEFORE INSERT ON loan_events
WHEN NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.created_by AND role = 'lender' AND lender_id = NEW.lender_id)
BEGIN SELECT RAISE(ABORT, 'not entered by this lender'); END;

CREATE TRIGGER events_dates BEFORE INSERT ON loan_events
WHEN NEW.event_date > date('now', '+8 hours')
  OR NEW.event_date < (SELECT release_date FROM loans WHERE id = NEW.loan_id)
BEGIN SELECT RAISE(ABORT, 'date is in the future or before the release date'); END;

CREATE TRIGGER events_after_cancel BEFORE INSERT ON loan_events
WHEN EXISTS (SELECT 1 FROM loan_events WHERE loan_id = NEW.loan_id AND type = 'cancel')
BEGIN SELECT RAISE(ABORT, 'loan is cancelled'); END;

-- While a payoff is active the only entry allowed is its own reversal.
CREATE TRIGGER events_after_payoff BEFORE INSERT ON loan_events
WHEN EXISTS (SELECT 1 FROM loan_events p WHERE p.loan_id = NEW.loan_id AND p.type = 'payoff'
             AND NOT EXISTS (SELECT 1 FROM loan_events r WHERE r.target_event_id = p.id)
             AND NOT (NEW.type = 'reversal' AND NEW.target_event_id IS p.id))
BEGIN SELECT RAISE(ABORT, 'loan is paid off; reverse the payoff first'); END;

CREATE TRIGGER events_payoff_date BEFORE INSERT ON loan_events
WHEN NEW.type = 'payoff' AND EXISTS (
  SELECT 1 FROM loan_events p WHERE p.loan_id = NEW.loan_id AND p.type = 'payment' AND p.event_date > NEW.event_date
    AND NOT EXISTS (SELECT 1 FROM loan_events r WHERE r.target_event_id = p.id))
BEGIN SELECT RAISE(ABORT, 'payoff is dated before a payment'); END;

CREATE TRIGGER events_reversal_target BEFORE INSERT ON loan_events
WHEN NEW.type = 'reversal' AND NOT EXISTS (
  SELECT 1 FROM loan_events WHERE id = NEW.target_event_id AND loan_id = NEW.loan_id AND type IN ('payment', 'payoff'))
BEGIN SELECT RAISE(ABORT, 'only a payment or payoff on this loan can be reversed'); END;

CREATE TRIGGER events_cancel BEFORE INSERT ON loan_events
WHEN NEW.type = 'cancel' AND EXISTS (
  SELECT 1 FROM loan_events p WHERE p.loan_id = NEW.loan_id AND p.type IN ('payment', 'payoff')
    AND NOT EXISTS (SELECT 1 FROM loan_events r WHERE r.target_event_id = p.id))
BEGIN SELECT RAISE(ABORT, 'loan has active payments'); END;

CREATE TRIGGER events_fixed BEFORE UPDATE ON loan_events
BEGIN SELECT RAISE(ABORT, 'entries are never edited'); END;

CREATE TRIGGER events_keep BEFORE DELETE ON loan_events
BEGIN SELECT RAISE(ABORT, 'entries are never deleted'); END;

---------------------------------------------------------------------------------------------------
-- Audit log rules
---------------------------------------------------------------------------------------------------

CREATE TRIGGER audit_no_replace BEFORE INSERT ON audit_log
WHEN EXISTS (SELECT 1 FROM audit_log WHERE id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'audit entry already exists'); END;

CREATE TRIGGER audit_actor_scope BEFORE INSERT ON audit_log
WHEN EXISTS (SELECT 1 FROM accounts WHERE id = NEW.actor_account_id AND role <> 'admin'
             AND lender_id IS NOT NEW.lender_id)
BEGIN SELECT RAISE(ABORT, 'audit entry names another lender'); END;

CREATE TRIGGER audit_no_secrets BEFORE INSERT ON audit_log
WHEN EXISTS (SELECT 1 FROM json_tree(coalesce(NEW.old_values, '{}'))
             WHERE key LIKE '%password%' OR key LIKE '%hash%' OR key LIKE '%salt%' OR key LIKE '%token%')
  OR EXISTS (SELECT 1 FROM json_tree(coalesce(NEW.new_values, '{}'))
             WHERE key LIKE '%password%' OR key LIKE '%hash%' OR key LIKE '%salt%' OR key LIKE '%token%')
BEGIN SELECT RAISE(ABORT, 'secrets are never logged'); END;

CREATE TRIGGER audit_fixed BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;

CREATE TRIGGER audit_keep BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'the audit log is append-only'); END;
