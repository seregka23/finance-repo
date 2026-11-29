-- Initial private PostgreSQL schema. Apply only to a newly provisioned test DB.
BEGIN;
CREATE SCHEMA finance_app;
REVOKE ALL ON SCHEMA finance_app FROM PUBLIC;
SET LOCAL search_path = finance_app, pg_catalog;
CREATE FUNCTION json_valid(value text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN IF value IS NULL THEN RETURN false; END IF; PERFORM value::jsonb; RETURN true; EXCEPTION WHEN invalid_text_representation THEN RETURN false; END $$;
CREATE FUNCTION changes() RETURNS bigint LANGUAGE sql STABLE AS $$
 SELECT COALESCE(NULLIF(current_setting('finance.changes', true), ''), '0')::bigint
$$;
CREATE TABLE infrastructure_probe (
  id TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE households (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  base_currency TEXT NOT NULL DEFAULT 'RSD' CHECK (base_currency = 'RSD'),
  time_zone TEXT NOT NULL DEFAULT 'Europe/Belgrade',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE household_members (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  identity_subject TEXT,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  status TEXT NOT NULL CHECK (status IN ('invited', 'active', 'revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (household_id, id),
  UNIQUE (household_id, identity_subject),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT
);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('cash', 'bank', 'card')),
  currency TEXT NOT NULL CHECK (currency IN ('RSD', 'EUR', 'RUB', 'USD')),
  owner_member_id TEXT,
  designation TEXT NOT NULL CHECK (designation IN ('personal', 'business')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (household_id, id),
  UNIQUE (household_id, id, currency),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, owner_member_id) REFERENCES household_members(household_id, id) ON DELETE RESTRICT
);

CREATE TABLE categories (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('expense', 'income')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (household_id, id),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT
);

CREATE TABLE monthly_plans (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  month TEXT NOT NULL CHECK (month ~ '^[0-9]{4}-[0-9]{2}$' AND substr(month, 6, 2) BETWEEN '01' AND '12'),
  category_id TEXT NOT NULL,
  limit_minor BIGINT NOT NULL CHECK (limit_minor BETWEEN 0 AND 9007199254740991),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (household_id, id),
  UNIQUE (household_id, month, category_id),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, category_id) REFERENCES categories(household_id, id) ON DELETE RESTRICT
);

CREATE TABLE transactions (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('expense', 'income', 'transfer', 'fee', 'refund')),
  transaction_date TEXT NOT NULL CHECK (transaction_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  category_id TEXT,
  merchant TEXT,
  note TEXT,
  author_member_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'void')),
  version BIGINT NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
  parent_transaction_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (household_id, id),
  CHECK (parent_transaction_id IS NULL OR parent_transaction_id <> id),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, category_id) REFERENCES categories(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, author_member_id) REFERENCES household_members(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, parent_transaction_id) REFERENCES transactions(household_id, id) ON DELETE RESTRICT
);

CREATE INDEX transactions_household_date_id_idx ON transactions(household_id, transaction_date DESC, id DESC);

CREATE TABLE account_movements (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  transaction_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('transaction', 'opening_balance', 'adjustment')),
  movement_date TEXT NOT NULL CHECK (movement_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  amount_minor BIGINT NOT NULL CHECK (amount_minor BETWEEN -9007199254740991 AND 9007199254740991),
  currency TEXT NOT NULL CHECK (currency IN ('RSD', 'EUR', 'RUB', 'USD')),
  rsd_equivalent_minor BIGINT CHECK (rsd_equivalent_minor IS NULL OR (rsd_equivalent_minor BETWEEN -9007199254740991 AND 9007199254740991)),
  exchange_rate TEXT CHECK (exchange_rate IS NULL OR (length(exchange_rate) > 0 AND exchange_rate !~ '[^0-9.]' AND exchange_rate NOT LIKE '%.%.%' AND left(exchange_rate, 1) <> '.' AND right(exchange_rate, 1) <> '.' AND length(replace(replace(exchange_rate, '0', ''), '.', '')) > 0)),
  exchange_rate_source TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (household_id, id),
  CHECK ((type = 'transaction' AND transaction_id IS NOT NULL) OR (type IN ('opening_balance', 'adjustment') AND transaction_id IS NULL)),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, account_id, currency) REFERENCES accounts(household_id, id, currency) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, transaction_id) REFERENCES transactions(household_id, id) ON DELETE RESTRICT
);

CREATE INDEX account_movements_account_idx ON account_movements(household_id, account_id);

CREATE INDEX account_movements_transaction_idx ON account_movements(household_id, transaction_id);

CREATE TABLE reserves (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (household_id, id),
  UNIQUE (household_id, id, account_id),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, account_id) REFERENCES accounts(household_id, id) ON DELETE RESTRICT
);

CREATE TABLE reserve_movements (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  reserve_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  transaction_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('allocation', 'release', 'spend', 'reversal')),
  movement_date TEXT NOT NULL CHECK (movement_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  amount_minor BIGINT NOT NULL CHECK (amount_minor BETWEEN -9007199254740991 AND 9007199254740991),
  created_at TEXT NOT NULL,
  UNIQUE (household_id, id),
  CHECK (type NOT IN ('spend', 'reversal') OR transaction_id IS NOT NULL),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, reserve_id, account_id) REFERENCES reserves(household_id, id, account_id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, transaction_id) REFERENCES transactions(household_id, id) ON DELETE RESTRICT
);

CREATE INDEX reserve_movements_reserve_idx ON reserve_movements(household_id, reserve_id);

CREATE TABLE audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  actor_member_id TEXT NOT NULL,
  action TEXT NOT NULL,
  account_id TEXT,
  category_id TEXT,
  monthly_plan_id TEXT,
  transaction_id TEXT,
  reserve_id TEXT,
  details_json TEXT CHECK (details_json IS NULL OR json_valid(details_json)),
  created_at TEXT NOT NULL,
  UNIQUE (household_id, id),
  CHECK ((account_id IS NOT NULL)::integer + (category_id IS NOT NULL)::integer + (monthly_plan_id IS NOT NULL)::integer + (transaction_id IS NOT NULL)::integer + (reserve_id IS NOT NULL)::integer <= 1),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, actor_member_id) REFERENCES household_members(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, account_id) REFERENCES accounts(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, category_id) REFERENCES categories(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, monthly_plan_id) REFERENCES monthly_plans(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, transaction_id) REFERENCES transactions(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, reserve_id) REFERENCES reserves(household_id, id) ON DELETE RESTRICT
);

CREATE TABLE import_drafts (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  author_member_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  extracted_fields_json TEXT NOT NULL CHECK (json_valid(extracted_fields_json)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'discarded')),
  suggested_account_id TEXT,
  suggested_category_id TEXT,
  decision_provider TEXT,
  transaction_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (household_id, id),
  UNIQUE (household_id, source_type, source_hash),
  UNIQUE (household_id, id, transaction_id),
  CHECK (status <> 'confirmed' OR transaction_id IS NOT NULL),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, author_member_id) REFERENCES household_members(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, suggested_account_id) REFERENCES accounts(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, suggested_category_id) REFERENCES categories(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, transaction_id) REFERENCES transactions(household_id, id) ON DELETE RESTRICT
);

CREATE TABLE receipt_items (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  import_draft_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  name TEXT NOT NULL,
  quantity TEXT,
  unit_price_minor BIGINT CHECK (unit_price_minor IS NULL OR (unit_price_minor BETWEEN 0 AND 9007199254740991)),
  line_total_minor BIGINT CHECK (line_total_minor IS NULL OR (line_total_minor BETWEEN 0 AND 9007199254740991)),
  created_at TEXT NOT NULL,
  UNIQUE (household_id, id),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, import_draft_id, transaction_id) REFERENCES import_drafts(household_id, id, transaction_id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, transaction_id) REFERENCES transactions(household_id, id) ON DELETE RESTRICT
);

CREATE TABLE import_references (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_record_id TEXT NOT NULL,
  account_id TEXT,
  category_id TEXT,
  monthly_plan_id TEXT,
  transaction_id TEXT,
  reserve_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (household_id, id),
  UNIQUE (household_id, source_type, source_record_id),
  CHECK ((account_id IS NOT NULL)::integer + (category_id IS NOT NULL)::integer + (monthly_plan_id IS NOT NULL)::integer + (transaction_id IS NOT NULL)::integer + (reserve_id IS NOT NULL)::integer = 1),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, account_id) REFERENCES accounts(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, category_id) REFERENCES categories(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, monthly_plan_id) REFERENCES monthly_plans(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, transaction_id) REFERENCES transactions(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, reserve_id) REFERENCES reserves(household_id, id) ON DELETE RESTRICT
);

CREATE TABLE idempotency_keys (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (household_id, member_id, request_key),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, member_id) REFERENCES household_members(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, transaction_id) REFERENCES transactions(household_id, id) ON DELETE RESTRICT
);

ALTER TABLE household_members ADD COLUMN email TEXT CHECK (email IS NULL OR (length(email) > 0 AND email = lower(email)));

CREATE TABLE household_invitations (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL,
  email TEXT NOT NULL CHECK (length(email) > 0 AND email = lower(email)),
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) > 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'revoked')),
  expires_at INTEGER NOT NULL CHECK (TRUE),
  created_by_member_id TEXT NOT NULL,
  accepted_by_member_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, created_by_member_id) REFERENCES household_members(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, accepted_by_member_id) REFERENCES household_members(household_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX household_invitations_pending_email_idx
  ON household_invitations(household_id, email) WHERE status = 'pending';

CREATE INDEX household_invitations_slots_idx
  ON household_invitations(household_id, status, expires_at);

CREATE TABLE auth_users (
  id TEXT NOT NULL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) <= 254),
  password_algorithm TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE auth_sessions (
  token_hash TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL CHECK (expires_at > 0),
  created_at INTEGER NOT NULL
);

CREATE INDEX auth_sessions_user_id ON auth_sessions(user_id);

CREATE TABLE auth_throttles (
  key TEXT NOT NULL PRIMARY KEY,
  window_start INTEGER NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts > 0)
);

CREATE TABLE posting_requests (
 id TEXT PRIMARY KEY NOT NULL, household_id TEXT NOT NULL, member_id TEXT NOT NULL,
 request_key TEXT NOT NULL, payload TEXT NOT NULL, response_json TEXT,
 UNIQUE(household_id, member_id, request_key),
 FOREIGN KEY(household_id, member_id) REFERENCES household_members(household_id, id)
);

CREATE TABLE posting_details (
 transaction_id TEXT PRIMARY KEY NOT NULL, household_id TEXT NOT NULL,
 account_id TEXT NOT NULL, amount_minor BIGINT NOT NULL CHECK(amount_minor BETWEEN 1 AND 9007199254740991),
 currency TEXT NOT NULL, rsd_equivalent_minor BIGINT, exchange_rate TEXT, exchange_rate_source TEXT,
 FOREIGN KEY(household_id, transaction_id) REFERENCES transactions(household_id, id),
 FOREIGN KEY(household_id, account_id, currency) REFERENCES accounts(household_id, id, currency) DEFERRABLE INITIALLY DEFERRED
);

ALTER TABLE accounts ADD COLUMN version BIGINT NOT NULL DEFAULT 1 CHECK(version BETWEEN 1 AND 9007199254740991);

ALTER TABLE accounts ADD COLUMN currency_locked INTEGER NOT NULL DEFAULT 0 CHECK(currency_locked IN (0,1));

CREATE INDEX account_movements_page_idx ON account_movements(household_id,account_id,movement_date DESC,id DESC);

CREATE TABLE transfer_details (
 transaction_id TEXT PRIMARY KEY NOT NULL, household_id TEXT NOT NULL,
 from_account_id TEXT NOT NULL, to_account_id TEXT NOT NULL,
 debit_amount_minor BIGINT NOT NULL CHECK(debit_amount_minor BETWEEN 1 AND 9007199254740991),
 credit_amount_minor BIGINT NOT NULL CHECK(credit_amount_minor BETWEEN 1 AND 9007199254740991),
 debit_currency TEXT NOT NULL, credit_currency TEXT NOT NULL, fee_transaction_id TEXT,
 CHECK(from_account_id<>to_account_id),
 CHECK(debit_currency<>credit_currency OR debit_amount_minor=credit_amount_minor),
 FOREIGN KEY(household_id,transaction_id) REFERENCES transactions(household_id,id),
 FOREIGN KEY(household_id,from_account_id,debit_currency) REFERENCES accounts(household_id,id,currency),
 FOREIGN KEY(household_id,to_account_id,credit_currency) REFERENCES accounts(household_id,id,currency),
 FOREIGN KEY(household_id,fee_transaction_id) REFERENCES transactions(household_id,id)
);

CREATE UNIQUE INDEX transfer_details_fee_idx ON transfer_details(household_id,fee_transaction_id) WHERE fee_transaction_id IS NOT NULL;

CREATE TABLE refund_details (
 transaction_id TEXT PRIMARY KEY NOT NULL,
 household_id TEXT NOT NULL,
 purchase_transaction_id TEXT NOT NULL,
 allocation_sequence BIGINT NOT NULL CHECK(allocation_sequence BETWEEN 1 AND 9007199254740991),
 UNIQUE(household_id, transaction_id),
 UNIQUE(household_id, purchase_transaction_id, allocation_sequence),
 CHECK(transaction_id<>purchase_transaction_id),
 FOREIGN KEY(household_id, transaction_id) REFERENCES transactions(household_id, id),
 FOREIGN KEY(household_id, purchase_transaction_id) REFERENCES transactions(household_id, id)
);

CREATE TABLE reserve_funding_managed (
 transaction_id TEXT PRIMARY KEY NOT NULL,
 household_id TEXT NOT NULL,
 UNIQUE(household_id,transaction_id),
 FOREIGN KEY(household_id,transaction_id) REFERENCES transactions(household_id,id)
);

CREATE INDEX reserve_movements_transaction_idx ON reserve_movements(household_id,transaction_id,reserve_id);

CREATE INDEX reserve_movements_account_idx ON reserve_movements(household_id,account_id);

ALTER TABLE accounts ADD COLUMN bank_name TEXT;

ALTER TABLE accounts ADD COLUMN card_last_four TEXT;

CREATE INDEX accounts_import_match_idx ON accounts(household_id,card_last_four,currency,status) WHERE bank_name IS NOT NULL;

ALTER TABLE import_drafts ADD COLUMN confirmation_hash TEXT;

-- Shared category identity and eligibility assertions.
CREATE FUNCTION category_type_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.type <> OLD.type THEN RAISE EXCEPTION 'category_type_immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER category_type_immutable BEFORE UPDATE OF type ON categories FOR EACH ROW EXECUTE FUNCTION category_type_guard();
CREATE VIEW category_selection_checks AS SELECT NULL::text household_id, NULL::text category_id, NULL::text usage WHERE false;
CREATE FUNCTION category_selection_assert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.household_id IS NULL OR (
   (NEW.usage = 'transfer' AND NEW.category_id IS NULL) OR
   (NEW.usage IN ('expense','fee','refund','budget','income') AND EXISTS (
    SELECT 1 FROM categories WHERE household_id=NEW.household_id AND id=NEW.category_id AND status='active'
     AND type=CASE WHEN NEW.usage='income' THEN 'income' ELSE 'expense' END))) IS NOT TRUE
 THEN RAISE EXCEPTION 'category_not_eligible'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER category_selection_checks_insert INSTEAD OF INSERT ON category_selection_checks FOR EACH ROW EXECUTE FUNCTION category_selection_assert();

-- This transaction-local value is supplied by the batch adapter after each
-- top-level statement; assertions abort the surrounding transaction on zero.
CREATE VIEW posting_write_checks AS SELECT NULL::bigint changed WHERE false;
CREATE FUNCTION posting_write_assert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.changed IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'posting_result_invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER posting_write_checks_insert INSTEAD OF INSERT ON posting_write_checks FOR EACH ROW EXECUTE FUNCTION posting_write_assert();

CREATE VIEW household_access_checks AS SELECT NULL::text household_id,NULL::text identity_subject,NULL::text required_role WHERE false;
CREATE FUNCTION household_access_assert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.required_role IS NULL OR NEW.required_role NOT IN ('member','owner') OR NOT EXISTS (
  SELECT 1 FROM household_members m JOIN households h ON h.id=m.household_id
  WHERE m.household_id=NEW.household_id AND m.identity_subject=NEW.identity_subject
  AND m.status='active' AND h.status='active' AND (NEW.required_role='member' OR m.role='owner'))
 THEN RAISE EXCEPTION 'household_access_denied'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER household_access_checks_insert INSTEAD OF INSERT ON household_access_checks FOR EACH ROW EXECUTE FUNCTION household_access_assert();

CREATE VIEW invitation_acceptance_checks AS SELECT NULL::text token_hash,NULL::text email WHERE false;
CREATE FUNCTION invitation_acceptance_assert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM household_invitations i JOIN households h ON h.id=i.household_id AND h.status='active'
 JOIN household_members m ON m.household_id=i.household_id AND m.id=i.created_by_member_id AND m.status='active' AND m.role='owner'
 WHERE i.token_hash=NEW.token_hash AND i.email=NEW.email AND i.status='pending' AND i.expires_at>extract(epoch FROM now())::bigint)
 THEN RAISE EXCEPTION 'invitation_invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER invitation_acceptance_checks_insert INSTEAD OF INSERT ON invitation_acceptance_checks FOR EACH ROW EXECUTE FUNCTION invitation_acceptance_assert();

CREATE VIEW transaction_reporting_movements AS
 SELECT t.household_id,t.id AS transaction_id,t.type,t.transaction_date,t.category_id,
 m.id AS movement_id,m.account_id,m.amount_minor,m.currency,m.rsd_equivalent_minor
 FROM transactions t JOIN account_movements m ON m.household_id=t.household_id AND m.transaction_id=t.id
 WHERE t.status='posted' AND t.type IN ('expense','income','fee','refund') AND m.type='transaction';

CREATE FUNCTION account_import_metadata_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT ((NEW.bank_name IS NULL AND NEW.card_last_four IS NULL) OR
 (NEW.bank_name IS NOT NULL AND length(btrim(NEW.bank_name))>0 AND NEW.bank_name=btrim(NEW.bank_name)
 AND NEW.card_last_four IS NOT NULL AND NEW.card_last_four ~ '^[0-9]{4}$'))
 THEN RAISE EXCEPTION 'account_import_metadata_invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER accounts_import_metadata_insert BEFORE INSERT ON accounts FOR EACH ROW EXECUTE FUNCTION account_import_metadata_guard();
CREATE TRIGGER accounts_import_metadata_update BEFORE UPDATE OF bank_name,card_last_four ON accounts FOR EACH ROW EXECUTE FUNCTION account_import_metadata_guard();

CREATE FUNCTION import_drafts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN
  IF OLD.status='confirmed' THEN RAISE EXCEPTION 'import_confirmed_immutable'; END IF;
  RETURN OLD;
 END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.status='confirmed' OR NEW.confirmation_hash IS NOT NULL THEN RAISE EXCEPTION 'import_confirmation_invalid'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.status='confirmed' THEN RAISE EXCEPTION 'import_confirmed_immutable'; END IF;
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.household_id IS DISTINCT FROM OLD.household_id OR NEW.author_member_id IS DISTINCT FROM OLD.author_member_id OR NEW.source_type IS DISTINCT FROM OLD.source_type OR NEW.source_hash IS DISTINCT FROM OLD.source_hash OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN RAISE EXCEPTION 'import_identity_immutable'; END IF;
 IF (NEW.status='confirmed' AND (OLD.status<>'pending' OR NEW.transaction_id IS NULL OR NEW.confirmation_hash IS NULL OR NEW.confirmation_hash !~ '^[0-9a-f]{64}$')) OR (NEW.status<>'confirmed' AND NEW.confirmation_hash IS NOT NULL) THEN RAISE EXCEPTION 'import_confirmation_invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER import_drafts_write_guard BEFORE INSERT OR UPDATE OR DELETE ON import_drafts FOR EACH ROW EXECUTE FUNCTION import_drafts_guard();
CREATE FUNCTION receipt_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM import_drafts d WHERE d.household_id=NEW.household_id AND d.id=NEW.import_draft_id AND d.transaction_id=NEW.transaction_id AND d.status='confirmed') THEN RAISE EXCEPTION 'receipt_draft_invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER receipt_items_confirmed BEFORE INSERT OR UPDATE ON receipt_items FOR EACH ROW EXECUTE FUNCTION receipt_items_guard();

-- The account currency FK is checked at commit so the AFTER UPDATE trigger can
-- propagate a pre-transaction correction to opening/adjustment movements.
CREATE FUNCTION account_currency_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.currency IS DISTINCT FROM OLD.currency AND (OLD.currency_locked=1 OR EXISTS(SELECT 1 FROM reserves WHERE household_id=OLD.household_id AND account_id=OLD.id) OR EXISTS(SELECT 1 FROM reserve_movements WHERE household_id=OLD.household_id AND account_id=OLD.id)) THEN RAISE EXCEPTION 'account_currency_locked'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER accounts_currency_guard BEFORE UPDATE OF currency ON accounts FOR EACH ROW EXECUTE FUNCTION account_currency_guard();
CREATE FUNCTION account_currency_propagate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.currency IS DISTINCT FROM OLD.currency THEN
  UPDATE account_movements SET currency=NEW.currency,rsd_equivalent_minor=NULL,exchange_rate=NULL,exchange_rate_source=NULL WHERE household_id=NEW.household_id AND account_id=NEW.id AND type IN ('opening_balance','adjustment');
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER accounts_currency_propagate AFTER UPDATE OF currency ON accounts FOR EACH ROW EXECUTE FUNCTION account_currency_propagate();
CREATE FUNCTION account_lock_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.type='transaction' THEN UPDATE accounts SET currency_locked=1 WHERE household_id=NEW.household_id AND id=NEW.account_id; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER accounts_lock_transaction AFTER INSERT ON account_movements FOR EACH ROW EXECUTE FUNCTION account_lock_transaction();
CREATE VIEW account_checks AS SELECT NULL::text household_id,NULL::text account_id,NULL::bigint version,NULL::text owner_id,NULL::text operation,NULL::bigint amount WHERE false;
CREATE FUNCTION account_assert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE total numeric; reserved numeric;
BEGIN
 IF NEW.operation<>'create' AND NOT EXISTS(SELECT 1 FROM accounts WHERE household_id=NEW.household_id AND id=NEW.account_id) THEN RAISE EXCEPTION 'account_not_found'; END IF;
 IF NEW.operation<>'create' AND NOT EXISTS(SELECT 1 FROM accounts WHERE household_id=NEW.household_id AND id=NEW.account_id AND version=NEW.version AND version<9007199254740991) THEN RAISE EXCEPTION 'account_version_conflict'; END IF;
 IF NEW.operation IN ('create','update') AND NEW.owner_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM household_members WHERE household_id=NEW.household_id AND id=NEW.owner_id AND status='active') THEN RAISE EXCEPTION 'account_owner_ineligible'; END IF;
 IF NEW.operation IN ('adjust','update') AND NOT EXISTS(SELECT 1 FROM accounts WHERE household_id=NEW.household_id AND id=NEW.account_id AND status='active') THEN RAISE EXCEPTION 'account_ineligible'; END IF;
 IF NEW.operation='adjust' THEN
  SELECT COALESCE(sum(amount_minor),0) INTO total FROM account_movements WHERE household_id=NEW.household_id AND account_id=NEW.account_id;
  SELECT COALESCE(sum(amount_minor),0) INTO reserved FROM reserve_movements WHERE household_id=NEW.household_id AND account_id=NEW.account_id;
  IF total+NEW.amount-reserved<0 OR total+NEW.amount>9007199254740991 THEN RAISE EXCEPTION 'account_balance_invalid'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER account_checks_insert INSTEAD OF INSERT ON account_checks FOR EACH ROW EXECUTE FUNCTION account_assert();

-- Capacity checks require the caller's SERIALIZABLE transaction to prevent
-- concurrent members/invitations from both passing the predicate.
CREATE FUNCTION household_member_capacity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE others bigint; pending bigint;
BEGIN
 IF NEW.status='active' THEN
  SELECT count(*) INTO others FROM household_members WHERE household_id=NEW.household_id AND status='active' AND (TG_OP='INSERT' OR id<>OLD.id);
  SELECT count(*) INTO pending FROM household_invitations WHERE household_id=NEW.household_id AND status='pending' AND expires_at>extract(epoch FROM now())::bigint;
  IF others+pending>=2 THEN RAISE EXCEPTION 'household_capacity_exceeded'; END IF;
  IF NEW.role='owner' AND EXISTS(SELECT 1 FROM household_members WHERE household_id=NEW.household_id AND status='active' AND role='owner' AND (TG_OP='INSERT' OR id<>OLD.id)) THEN RAISE EXCEPTION 'household_owner_exists'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER household_members_capacity BEFORE INSERT OR UPDATE ON household_members FOR EACH ROW EXECUTE FUNCTION household_member_capacity_guard();
CREATE FUNCTION household_invitation_capacity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE active_count bigint; pending bigint;
BEGIN
 IF NEW.status='pending' AND NEW.expires_at>extract(epoch FROM now())::bigint THEN
  IF TG_OP='INSERT' AND EXISTS(SELECT 1 FROM household_members WHERE household_id=NEW.household_id AND status='active' AND email=NEW.email) THEN RAISE EXCEPTION 'invitation_member_exists'; END IF;
  SELECT count(*) INTO active_count FROM household_members WHERE household_id=NEW.household_id AND status='active';
  SELECT count(*) INTO pending FROM household_invitations WHERE household_id=NEW.household_id AND status='pending' AND expires_at>extract(epoch FROM now())::bigint AND (TG_OP='INSERT' OR id<>OLD.id);
  IF active_count+pending>=2 THEN RAISE EXCEPTION 'household_capacity_exceeded'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER household_invitations_capacity BEFORE INSERT OR UPDATE ON household_invitations FOR EACH ROW EXECUTE FUNCTION household_invitation_capacity_guard();

CREATE FUNCTION reserve_funding_managed_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'reserve_funding_immutable'; END IF;
 IF NOT EXISTS(SELECT 1 FROM transactions WHERE household_id=NEW.household_id AND id=NEW.transaction_id AND type='expense' AND status='posted') OR EXISTS(SELECT 1 FROM reserve_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) THEN RAISE EXCEPTION 'reserve_funding_legacy_or_invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reserve_funding_managed_guard BEFORE INSERT OR UPDATE OR DELETE ON reserve_funding_managed FOR EACH ROW EXECUTE FUNCTION reserve_funding_managed_guard();
CREATE FUNCTION account_reserve_archive_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.status='active' AND NEW.status='archived' AND (SELECT COALESCE(sum(amount_minor),0) FROM reserve_movements WHERE household_id=OLD.household_id AND account_id=OLD.id)<>0 THEN RAISE EXCEPTION 'account_reserve_nonzero'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER account_reserve_archive BEFORE UPDATE OF status ON accounts FOR EACH ROW EXECUTE FUNCTION account_reserve_archive_guard();
CREATE VIEW reserve_checks AS SELECT NULL::text household_id,NULL::text reserve_id,NULL::text account_id,NULL::text transaction_id,NULL::text operation,NULL::bigint amount_minor WHERE false;
CREATE FUNCTION reserve_assert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.operation NOT IN ('create','allocation','release','spend','reversal') THEN RAISE EXCEPTION 'reserve_operation_invalid'; END IF;
 IF NOT EXISTS(SELECT 1 FROM accounts WHERE household_id=NEW.household_id AND id=NEW.account_id AND status='active') THEN RAISE EXCEPTION 'reserve_account_ineligible'; END IF;
 IF NEW.operation<>'create' AND NOT EXISTS(SELECT 1 FROM reserves WHERE household_id=NEW.household_id AND id=NEW.reserve_id AND account_id=NEW.account_id AND status='active') THEN RAISE EXCEPTION 'reserve_ineligible'; END IF;
 IF NEW.operation<>'create' AND (NEW.amount_minor IS NULL OR NEW.amount_minor NOT BETWEEN 1 AND 9007199254740991) THEN RAISE EXCEPTION 'reserve_amount_invalid'; END IF;
 IF NEW.operation IN ('allocation','release') AND NEW.transaction_id IS NOT NULL THEN RAISE EXCEPTION 'reserve_operation_invalid'; END IF;
 IF NEW.operation IN ('spend','reversal') AND NOT EXISTS(SELECT 1 FROM reserve_funding_managed f JOIN transactions t ON t.household_id=f.household_id AND t.id=f.transaction_id WHERE f.household_id=NEW.household_id AND f.transaction_id=NEW.transaction_id AND t.type='expense' AND t.status='posted') THEN RAISE EXCEPTION 'reserve_funding_invalid'; END IF;
 IF NEW.operation='allocation' AND ((SELECT COALESCE(sum(amount_minor),0) FROM account_movements WHERE household_id=NEW.household_id AND account_id=NEW.account_id)-(SELECT COALESCE(sum(amount_minor),0) FROM reserve_movements WHERE household_id=NEW.household_id AND account_id=NEW.account_id)<NEW.amount_minor OR (SELECT COALESCE(sum(amount_minor),0) FROM reserve_movements WHERE household_id=NEW.household_id AND reserve_id=NEW.reserve_id)>9007199254740991-NEW.amount_minor) THEN RAISE EXCEPTION 'reserve_balance_invalid'; END IF;
 IF NEW.operation IN ('release','spend') AND (SELECT COALESCE(sum(amount_minor),0) FROM reserve_movements WHERE household_id=NEW.household_id AND reserve_id=NEW.reserve_id)<NEW.amount_minor THEN RAISE EXCEPTION 'reserve_balance_invalid'; END IF;
 IF NEW.operation='reversal' AND (SELECT COALESCE(sum(amount_minor),0) FROM reserve_movements WHERE household_id=NEW.household_id AND reserve_id=NEW.reserve_id AND transaction_id=NEW.transaction_id)>-NEW.amount_minor THEN RAISE EXCEPTION 'reserve_funding_invalid'; END IF;
 IF NEW.operation='reversal' AND (SELECT COALESCE(sum(amount_minor),0) FROM reserve_movements WHERE household_id=NEW.household_id AND reserve_id=NEW.reserve_id)>9007199254740991-NEW.amount_minor THEN RAISE EXCEPTION 'reserve_balance_invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reserve_checks_insert INSTEAD OF INSERT ON reserve_checks FOR EACH ROW EXECUTE FUNCTION reserve_assert();
CREATE VIEW reserve_movement_result_checks AS SELECT NULL::text id,NULL::text household_id,NULL::text reserve_id,NULL::text account_id,NULL::text transaction_id,NULL::text operation,NULL::bigint amount_minor WHERE false;
CREATE FUNCTION reserve_movement_result_assert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM reserve_movements m WHERE m.id=NEW.id AND m.household_id=NEW.household_id AND m.reserve_id=NEW.reserve_id AND m.account_id=NEW.account_id AND m.transaction_id IS NOT DISTINCT FROM NEW.transaction_id AND m.type=NEW.operation AND m.amount_minor=CASE WHEN NEW.operation IN ('allocation','reversal') THEN NEW.amount_minor ELSE -NEW.amount_minor END) THEN RAISE EXCEPTION 'reserve_result_invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reserve_movement_result_checks_insert INSTEAD OF INSERT ON reserve_movement_result_checks FOR EACH ROW EXECUTE FUNCTION reserve_movement_result_assert();

CREATE VIEW posting_checks AS SELECT NULL::text household_id,NULL::text transaction_id,NULL::bigint version,NULL::text account_id,NULL::text currency,NULL::text category_id,NULL::text type,NULL::bigint amount_minor,NULL::text operation,NULL::bigint reserve_adjusted WHERE false;
CREATE FUNCTION posting_assert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN

 IF NEW.operation <> 'post' AND NOT EXISTS (
   SELECT 1 FROM transactions t JOIN posting_details d ON d.transaction_id=t.id AND d.household_id=t.household_id
   WHERE t.household_id=NEW.household_id AND t.id=NEW.transaction_id AND t.status='posted' AND t.version=NEW.version AND t.version<9007199254740991 AND t.type IN ('expense','income')
 ) THEN RAISE EXCEPTION 'posting_version_conflict'; END IF;
 IF NEW.operation <> 'post' AND (
   EXISTS(SELECT 1 FROM transactions WHERE household_id=NEW.household_id AND ((parent_transaction_id=NEW.transaction_id AND NOT (type='refund' AND EXISTS (SELECT 1 FROM refund_details rd WHERE rd.household_id=transactions.household_id AND rd.transaction_id=transactions.id AND rd.purchase_transaction_id=NEW.transaction_id))) OR (id=NEW.transaction_id AND parent_transaction_id IS NOT NULL))) OR
   (EXISTS(SELECT 1 FROM reserve_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) AND NOT (NEW.reserve_adjusted IS NOT DISTINCT FROM 1 AND EXISTS(SELECT 1 FROM reserve_funding_managed WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id))) OR
   EXISTS(SELECT 1 FROM import_drafts WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR
   EXISTS(SELECT 1 FROM receipt_items WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR
   EXISTS(SELECT 1 FROM import_references WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR
   (SELECT count(*) FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) <> 1
 ) THEN RAISE EXCEPTION 'posting_linked'; END IF;

 IF NEW.operation <> 'post' AND EXISTS (
   SELECT 1 FROM transactions r WHERE r.household_id=NEW.household_id AND r.parent_transaction_id=NEW.transaction_id AND r.type='refund' AND r.status='posted'
 ) AND (NEW.operation='void' OR NEW.type<>'expense' OR NEW.currency IS DISTINCT FROM (SELECT currency FROM posting_details WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id)
 OR NEW.category_id IS DISTINCT FROM (SELECT category_id FROM transactions WHERE household_id=NEW.household_id AND id=NEW.transaction_id)
 OR -CAST(NEW.amount_minor AS BIGINT) < (SELECT COALESCE(SUM(d.amount_minor),0) FROM transactions r JOIN posting_details d ON d.household_id=r.household_id AND d.transaction_id=r.id WHERE r.household_id=NEW.household_id AND r.parent_transaction_id=NEW.transaction_id AND r.type='refund' AND r.status='posted'))
 THEN RAISE EXCEPTION 'posting_refunds_conflict'; END IF;
 IF NEW.operation <> 'void' AND NOT EXISTS (
   SELECT 1 FROM accounts WHERE household_id=NEW.household_id AND id=NEW.account_id AND status='active' AND currency=NEW.currency
 ) THEN RAISE EXCEPTION 'posting_account_ineligible'; END IF;


 IF EXISTS (
   SELECT 1 FROM accounts a WHERE a.household_id=NEW.household_id AND a.status<>'active'
     AND a.id IN (SELECT account_id FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id)
 ) THEN RAISE EXCEPTION 'posting_account_ineligible'; END IF;
 IF NEW.operation <> 'void' AND NOT EXISTS (
   SELECT 1 FROM categories WHERE household_id=NEW.household_id AND id=NEW.category_id AND status='active' AND type=NEW.type
 ) THEN RAISE EXCEPTION 'posting_category_ineligible'; END IF;


 IF EXISTS (
   SELECT 1 FROM accounts a WHERE a.household_id=NEW.household_id AND
     (a.id=NEW.account_id OR a.id IN (SELECT account_id FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id)) AND (
       (SELECT COALESCE(SUM(amount_minor),0) FROM account_movements m WHERE m.household_id=a.household_id AND m.account_id=a.id AND (m.transaction_id IS NULL OR m.transaction_id<>NEW.transaction_id))
       + CASE WHEN NEW.operation <> 'void' AND a.id=NEW.account_id THEN CAST(NEW.amount_minor AS BIGINT) ELSE 0 END
       - (SELECT COALESCE(SUM(amount_minor),0) FROM reserve_movements r WHERE r.household_id=a.household_id AND r.account_id=a.id)
       < 0 OR
       (SELECT COALESCE(SUM(amount_minor),0) FROM account_movements m WHERE m.household_id=a.household_id AND m.account_id=a.id AND (m.transaction_id IS NULL OR m.transaction_id<>NEW.transaction_id))
       + CASE WHEN NEW.operation <> 'void' AND a.id=NEW.account_id THEN CAST(NEW.amount_minor AS BIGINT) ELSE 0 END > 9007199254740991
     )
 ) THEN RAISE EXCEPTION 'posting_balance_invalid'; END IF;

RETURN NEW;
END $$;
CREATE TRIGGER posting_checks_insert INSTEAD OF INSERT ON posting_checks FOR EACH ROW EXECUTE FUNCTION posting_assert();

CREATE VIEW reserve_funding_result_checks AS SELECT NULL::text household_id,NULL::text transaction_id,NULL::text reserve_id,NULL::text account_id,NULL::bigint amount_minor WHERE false;
CREATE FUNCTION reserve_funding_result_assert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN

 IF NOT EXISTS(SELECT 1 FROM reserve_funding_managed WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR NEW.amount_minor IS NULL OR NEW.amount_minor NOT BETWEEN 0 AND 9007199254740991 THEN RAISE EXCEPTION 'reserve_result_invalid'; END IF;
 IF EXISTS(SELECT 1 FROM reserve_movements m WHERE m.household_id=NEW.household_id AND m.transaction_id=NEW.transaction_id GROUP BY m.reserve_id,m.account_id HAVING SUM(m.amount_minor)>0 OR (SUM(m.amount_minor)<0 AND (m.reserve_id IS DISTINCT FROM NEW.reserve_id OR m.account_id IS DISTINCT FROM NEW.account_id))) OR -(SELECT COALESCE(SUM(amount_minor),0) FROM reserve_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id)<>NEW.amount_minor THEN RAISE EXCEPTION 'reserve_result_invalid'; END IF;
 IF NEW.amount_minor>0 AND NOT EXISTS(SELECT 1 FROM transactions t JOIN posting_details d ON d.household_id=t.household_id AND d.transaction_id=t.id JOIN reserves r ON r.household_id=t.household_id AND r.id=NEW.reserve_id AND r.account_id=d.account_id JOIN accounts a ON a.household_id=r.household_id AND a.id=r.account_id WHERE t.household_id=NEW.household_id AND t.id=NEW.transaction_id AND t.type='expense' AND t.status='posted' AND d.account_id=NEW.account_id AND d.currency=a.currency AND d.amount_minor>=NEW.amount_minor) THEN RAISE EXCEPTION 'reserve_result_invalid'; END IF;
 IF EXISTS(SELECT 1 FROM accounts a WHERE a.household_id=NEW.household_id AND a.id IN (SELECT account_id FROM reserve_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) AND ((SELECT COALESCE(SUM(amount_minor),0) FROM account_movements WHERE household_id=a.household_id AND account_id=a.id) - (SELECT COALESCE(SUM(amount_minor),0) FROM reserve_movements WHERE household_id=a.household_id AND account_id=a.id)<0 OR (SELECT COALESCE(SUM(amount_minor),0) FROM account_movements WHERE household_id=a.household_id AND account_id=a.id)>9007199254740991)) THEN RAISE EXCEPTION 'reserve_balance_invalid'; END IF;

RETURN NEW; END $$;
CREATE TRIGGER reserve_funding_result_checks_insert INSTEAD OF INSERT ON reserve_funding_result_checks FOR EACH ROW EXECUTE FUNCTION reserve_funding_result_assert();

CREATE VIEW posting_request_checks AS SELECT NULL::text household_id,NULL::text member_id,NULL::text request_key,NULL::text payload WHERE false;
CREATE FUNCTION posting_request_assert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM posting_requests WHERE household_id=NEW.household_id AND member_id=NEW.member_id AND request_key=NEW.request_key AND payload=NEW.payload) THEN RAISE EXCEPTION 'posting_key_conflict'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER posting_request_checks_insert INSTEAD OF INSERT ON posting_request_checks FOR EACH ROW EXECUTE FUNCTION posting_request_assert();
CREATE VIEW posting_replay_checks AS SELECT NULL::text household_id,NULL::text member_id,NULL::text request_key WHERE false;
CREATE FUNCTION posting_replay_assert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM posting_requests WHERE household_id=NEW.household_id AND member_id=NEW.member_id AND request_key=NEW.request_key AND response_json IS NOT NULL AND json_valid(response_json)) THEN RAISE EXCEPTION 'posting_result_invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER posting_replay_checks_insert INSTEAD OF INSERT ON posting_replay_checks FOR EACH ROW EXECUTE FUNCTION posting_replay_assert();
CREATE VIEW refund_count_checks AS SELECT NULL::bigint changed,NULL::bigint expected WHERE false;
CREATE FUNCTION refund_count_assert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.changed IS DISTINCT FROM NEW.expected OR NEW.expected<0 THEN RAISE EXCEPTION 'refund_result_invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER refund_count_checks_insert INSTEAD OF INSERT ON refund_count_checks FOR EACH ROW EXECUTE FUNCTION refund_count_assert();
CREATE FUNCTION refund_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'refund_link_immutable'; END IF;
 IF NOT EXISTS(SELECT 1 FROM transactions r JOIN transactions p ON p.household_id=r.household_id AND p.id=r.parent_transaction_id WHERE r.household_id=NEW.household_id AND r.id=NEW.transaction_id AND r.type='refund' AND p.id=NEW.purchase_transaction_id AND p.type='expense') THEN RAISE EXCEPTION 'refund_link_invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER refund_link_guard BEFORE INSERT OR UPDATE ON refund_details FOR EACH ROW EXECUTE FUNCTION refund_link_guard();

CREATE VIEW posting_result_checks AS SELECT NULL::text household_id,NULL::text transaction_id,NULL::bigint version,NULL::text operation,NULL::text expected_json,NULL::bigint signed_amount,NULL::bigint signed_rsd,NULL::bigint positive_rsd,NULL::text audit_id,NULL::text claim_id WHERE false;
CREATE FUNCTION posting_result_assert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected jsonb;
BEGIN
 IF NEW.expected_json IS NOT NULL THEN expected := NEW.expected_json::jsonb; END IF;
 IF NOT EXISTS (
  SELECT 1 FROM transactions t JOIN posting_details d ON d.household_id=t.household_id AND d.transaction_id=t.id
  WHERE t.household_id=NEW.household_id AND t.id=NEW.transaction_id AND t.version=NEW.version
  AND t.status=CASE WHEN NEW.operation='void' THEN 'void' ELSE 'posted' END
  AND (NEW.operation='void' OR (t.type IS NOT DISTINCT FROM expected->>'type' AND t.transaction_date IS NOT DISTINCT FROM expected->>'transactionDate'
  AND t.category_id IS NOT DISTINCT FROM expected->>'categoryId' AND t.merchant IS NOT DISTINCT FROM expected->>'merchant'
  AND t.note IS NOT DISTINCT FROM expected->>'note' AND d.account_id IS NOT DISTINCT FROM expected->>'accountId'
  AND d.amount_minor=(expected->>'amountMinor')::bigint AND d.currency IS NOT DISTINCT FROM expected->>'currency'
  AND d.exchange_rate IS NOT DISTINCT FROM expected->>'exchangeRate' AND d.exchange_rate_source IS NOT DISTINCT FROM expected->>'exchangeRateSource'
  AND d.rsd_equivalent_minor IS NOT DISTINCT FROM NEW.positive_rsd))) THEN RAISE EXCEPTION 'posting_result_invalid'; END IF;
 IF (NEW.operation='void' AND EXISTS(SELECT 1 FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id)) OR
 (NEW.operation<>'void' AND ((SELECT count(*) FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id)<>1 OR NOT EXISTS(
  SELECT 1 FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id
  AND account_id IS NOT DISTINCT FROM expected->>'accountId' AND amount_minor=NEW.signed_amount
  AND currency IS NOT DISTINCT FROM expected->>'currency' AND movement_date IS NOT DISTINCT FROM expected->>'transactionDate'
  AND rsd_equivalent_minor IS NOT DISTINCT FROM NEW.signed_rsd AND exchange_rate IS NOT DISTINCT FROM expected->>'exchangeRate'
  AND exchange_rate_source IS NOT DISTINCT FROM expected->>'exchangeRateSource'))) THEN RAISE EXCEPTION 'posting_result_invalid'; END IF;
 IF NOT EXISTS(SELECT 1 FROM audit_events WHERE id=NEW.audit_id AND household_id=NEW.household_id AND transaction_id=NEW.transaction_id
  AND details_json IS NOT NULL AND (NEW.operation='post' OR (jsonb_typeof(details_json::jsonb->'before')='object' AND jsonb_typeof(details_json::jsonb->'after')='object'
  AND (details_json::jsonb #>> '{after,version}')::bigint=NEW.version AND details_json::jsonb #>> '{after,status}'=CASE WHEN NEW.operation='void' THEN 'void' ELSE 'posted' END))) THEN RAISE EXCEPTION 'posting_result_invalid'; END IF;
 IF NEW.operation='post' AND NOT EXISTS(SELECT 1 FROM posting_requests p JOIN idempotency_keys k ON k.household_id=p.household_id AND k.member_id=p.member_id AND k.request_key=p.request_key WHERE p.id=NEW.claim_id AND p.household_id=NEW.household_id AND p.response_json IS NOT NULL AND json_valid(p.response_json) AND p.response_json::jsonb->>'id'=NEW.transaction_id AND k.transaction_id=NEW.transaction_id) THEN RAISE EXCEPTION 'posting_result_invalid'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER posting_result_checks_insert INSTEAD OF INSERT ON posting_result_checks FOR EACH ROW EXECUTE FUNCTION posting_result_assert();

CREATE VIEW transfer_checks AS SELECT NULL::text household_id,NULL::text member_id,NULL::text transaction_id,NULL::bigint version,NULL::text operation,NULL::text expected_json WHERE false;
CREATE FUNCTION transfer_assert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN

 IF NEW.operation NOT IN ('post','edit','void') OR NOT EXISTS (SELECT 1 FROM household_members m JOIN households h ON h.id=m.household_id WHERE m.household_id=NEW.household_id AND m.id=NEW.member_id AND m.status='active' AND h.status='active') THEN RAISE EXCEPTION 'transfer_member_ineligible'; END IF;
 IF NEW.operation<>'post' AND NOT EXISTS (SELECT 1 FROM transactions t JOIN transfer_details d ON d.household_id=t.household_id AND d.transaction_id=t.id WHERE t.household_id=NEW.household_id AND t.id=NEW.transaction_id AND t.type='transfer' AND t.status='posted' AND t.version=NEW.version AND t.version<9007199254740991) THEN RAISE EXCEPTION 'transfer_version_conflict'; END IF;
 IF NEW.operation<>'post' AND (EXISTS(SELECT 1 FROM reserve_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR EXISTS(SELECT 1 FROM import_drafts WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR EXISTS(SELECT 1 FROM receipt_items WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR EXISTS(SELECT 1 FROM import_references WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id)) THEN RAISE EXCEPTION 'transfer_linked'; END IF;
 IF EXISTS(SELECT 1 FROM account_movements m JOIN accounts a ON a.household_id=m.household_id AND a.id=m.account_id WHERE m.household_id=NEW.household_id AND (m.transaction_id=NEW.transaction_id OR m.transaction_id IN (SELECT id FROM transactions WHERE household_id=NEW.household_id AND parent_transaction_id=NEW.transaction_id AND type='fee' AND status='posted')) AND a.status<>'active') THEN RAISE EXCEPTION 'transfer_account_ineligible'; END IF;
 IF NEW.operation<>'void' AND ((NEW.expected_json::jsonb #>> '{fromAccountId}') IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{toAccountId}') OR NOT EXISTS(SELECT 1 FROM accounts WHERE household_id=NEW.household_id AND id=(NEW.expected_json::jsonb #>> '{fromAccountId}') AND currency=(NEW.expected_json::jsonb #>> '{debitCurrency}') AND status='active') OR NOT EXISTS(SELECT 1 FROM accounts WHERE household_id=NEW.household_id AND id=(NEW.expected_json::jsonb #>> '{toAccountId}') AND currency=(NEW.expected_json::jsonb #>> '{creditCurrency}') AND status='active')) THEN RAISE EXCEPTION 'transfer_account_ineligible'; END IF;
 IF NEW.operation<>'void' AND (CAST((NEW.expected_json::jsonb #>> '{debitAmountMinor}') AS BIGINT) NOT BETWEEN 1 AND 9007199254740991 OR CAST((NEW.expected_json::jsonb #>> '{creditAmountMinor}') AS BIGINT) NOT BETWEEN 1 AND 9007199254740991 OR ((NEW.expected_json::jsonb #>> '{debitCurrency}')=(NEW.expected_json::jsonb #>> '{creditCurrency}') AND CAST((NEW.expected_json::jsonb #>> '{debitAmountMinor}') AS BIGINT)<>CAST((NEW.expected_json::jsonb #>> '{creditAmountMinor}') AS BIGINT))) THEN RAISE EXCEPTION 'transfer_amount_invalid'; END IF;
 IF NEW.operation<>'void' AND jsonb_typeof(NEW.expected_json::jsonb #> '{fee}')='object' AND (CAST((NEW.expected_json::jsonb #>> '{fee,amountMinor}') AS BIGINT) NOT BETWEEN 1 AND 9007199254740991 OR NOT EXISTS(SELECT 1 FROM categories WHERE household_id=NEW.household_id AND id=(NEW.expected_json::jsonb #>> '{fee,categoryId}') AND type='expense' AND status='active')) THEN RAISE EXCEPTION 'transfer_fee_invalid'; END IF;


 IF EXISTS(SELECT 1 FROM accounts a WHERE a.household_id=NEW.household_id AND (a.id IN ((NEW.expected_json::jsonb #>> '{fromAccountId}'),(NEW.expected_json::jsonb #>> '{toAccountId}')) OR a.id IN (SELECT account_id FROM account_movements WHERE household_id=NEW.household_id AND (transaction_id=NEW.transaction_id OR transaction_id IN (SELECT id FROM transactions WHERE household_id=NEW.household_id AND parent_transaction_id=NEW.transaction_id AND type='fee' AND status='posted')))) AND (
 (SELECT COALESCE(SUM(amount_minor),0) FROM account_movements m WHERE m.household_id=a.household_id AND m.account_id=a.id AND (m.transaction_id IS NULL OR (m.transaction_id<>NEW.transaction_id AND m.transaction_id NOT IN (SELECT id FROM transactions WHERE household_id=NEW.household_id AND parent_transaction_id=NEW.transaction_id AND type='fee' AND status='posted'))))
 + CASE WHEN NEW.operation<>'void' AND a.id=(NEW.expected_json::jsonb #>> '{fromAccountId}') THEN -CAST((NEW.expected_json::jsonb #>> '{debitAmountMinor}') AS BIGINT)-COALESCE(CAST((NEW.expected_json::jsonb #>> '{fee,amountMinor}') AS BIGINT),0) ELSE 0 END
 + CASE WHEN NEW.operation<>'void' AND a.id=(NEW.expected_json::jsonb #>> '{toAccountId}') THEN CAST((NEW.expected_json::jsonb #>> '{creditAmountMinor}') AS BIGINT) ELSE 0 END
 - (SELECT COALESCE(SUM(amount_minor),0) FROM reserve_movements r WHERE r.household_id=a.household_id AND r.account_id=a.id)<0 OR
 (SELECT COALESCE(SUM(amount_minor),0) FROM account_movements m WHERE m.household_id=a.household_id AND m.account_id=a.id AND (m.transaction_id IS NULL OR (m.transaction_id<>NEW.transaction_id AND m.transaction_id NOT IN (SELECT id FROM transactions WHERE household_id=NEW.household_id AND parent_transaction_id=NEW.transaction_id AND type='fee' AND status='posted'))))
 + CASE WHEN NEW.operation<>'void' AND a.id=(NEW.expected_json::jsonb #>> '{fromAccountId}') THEN -CAST((NEW.expected_json::jsonb #>> '{debitAmountMinor}') AS BIGINT)-COALESCE(CAST((NEW.expected_json::jsonb #>> '{fee,amountMinor}') AS BIGINT),0) ELSE 0 END
 + CASE WHEN NEW.operation<>'void' AND a.id=(NEW.expected_json::jsonb #>> '{toAccountId}') THEN CAST((NEW.expected_json::jsonb #>> '{creditAmountMinor}') AS BIGINT) ELSE 0 END > 9007199254740991)) THEN RAISE EXCEPTION 'transfer_balance_invalid'; END IF;

RETURN NEW; END $$;
CREATE TRIGGER transfer_checks_insert INSTEAD OF INSERT ON transfer_checks FOR EACH ROW EXECUTE FUNCTION transfer_assert();

CREATE VIEW transfer_result_checks AS SELECT NULL::text household_id,NULL::text transaction_id,NULL::bigint version,NULL::text operation,NULL::text expected_json,NULL::text fee_id,NULL::bigint fee_rsd,NULL::text audit_id,NULL::text claim_id WHERE false;
CREATE FUNCTION transfer_result_assert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN

 IF NOT EXISTS(SELECT 1 FROM transactions t JOIN transfer_details d ON d.household_id=t.household_id AND d.transaction_id=t.id WHERE t.household_id=NEW.household_id AND t.id=NEW.transaction_id AND t.type='transfer' AND t.version=NEW.version AND t.status=CASE WHEN NEW.operation='void' THEN 'void' ELSE 'posted' END AND (NEW.operation='void' OR (t.transaction_date IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{transactionDate}') AND t.category_id IS NULL AND t.merchant IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{merchant}') AND t.note IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{note}') AND d.from_account_id IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{fromAccountId}') AND d.to_account_id IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{toAccountId}') AND d.debit_currency IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{debitCurrency}') AND d.credit_currency IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{creditCurrency}') AND d.debit_amount_minor=CAST((NEW.expected_json::jsonb #>> '{debitAmountMinor}') AS BIGINT) AND d.credit_amount_minor=CAST((NEW.expected_json::jsonb #>> '{creditAmountMinor}') AS BIGINT) AND d.fee_transaction_id IS NOT DISTINCT FROM NEW.fee_id))) THEN RAISE EXCEPTION 'transfer_result_invalid'; END IF;
 IF NEW.operation='void' AND EXISTS(SELECT 1 FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR NEW.operation<>'void' AND ((SELECT count(*) FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id)<>2 OR NOT EXISTS(SELECT 1 FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id AND type='transaction' AND account_id=(NEW.expected_json::jsonb #>> '{fromAccountId}') AND currency=(NEW.expected_json::jsonb #>> '{debitCurrency}') AND movement_date=(NEW.expected_json::jsonb #>> '{transactionDate}') AND amount_minor=-CAST((NEW.expected_json::jsonb #>> '{debitAmountMinor}') AS BIGINT)) OR NOT EXISTS(SELECT 1 FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id AND type='transaction' AND account_id=(NEW.expected_json::jsonb #>> '{toAccountId}') AND currency=(NEW.expected_json::jsonb #>> '{creditCurrency}') AND movement_date=(NEW.expected_json::jsonb #>> '{transactionDate}') AND amount_minor=CAST((NEW.expected_json::jsonb #>> '{creditAmountMinor}') AS BIGINT))) THEN RAISE EXCEPTION 'transfer_result_invalid'; END IF;
 IF NEW.operation<>'void' AND ((NEW.fee_id IS NOT NULL AND (NEW.fee_rsd IS NULL OR CAST(NEW.fee_rsd AS BIGINT) NOT BETWEEN 0 AND 9007199254740991)) OR (jsonb_typeof(NEW.expected_json::jsonb #> '{fee}')='object') <> (NEW.fee_id IS NOT NULL) OR NEW.fee_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM transactions f JOIN posting_details p ON p.household_id=f.household_id AND p.transaction_id=f.id WHERE f.household_id=NEW.household_id AND f.id=NEW.fee_id AND f.type='fee' AND f.parent_transaction_id=NEW.transaction_id AND f.status='posted' AND f.transaction_date=(NEW.expected_json::jsonb #>> '{transactionDate}') AND f.category_id=(NEW.expected_json::jsonb #>> '{fee,categoryId}') AND p.account_id=(NEW.expected_json::jsonb #>> '{fromAccountId}') AND p.currency=(NEW.expected_json::jsonb #>> '{debitCurrency}') AND p.amount_minor=CAST((NEW.expected_json::jsonb #>> '{fee,amountMinor}') AS BIGINT) AND p.rsd_equivalent_minor IS NOT DISTINCT FROM CAST(NEW.fee_rsd AS BIGINT) AND p.exchange_rate IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{fee,exchangeRate}') AND p.exchange_rate_source IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{fee,exchangeRateSource}') AND (SELECT count(*) FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=f.id)=1 AND EXISTS(SELECT 1 FROM account_movements m WHERE m.household_id=f.household_id AND m.transaction_id=f.id AND m.type='transaction' AND m.account_id=p.account_id AND m.currency=p.currency AND m.movement_date=f.transaction_date AND m.amount_minor=-p.amount_minor AND m.rsd_equivalent_minor IS NOT DISTINCT FROM -p.rsd_equivalent_minor AND m.exchange_rate IS NOT DISTINCT FROM p.exchange_rate AND m.exchange_rate_source IS NOT DISTINCT FROM p.exchange_rate_source))) THEN RAISE EXCEPTION 'transfer_result_invalid'; END IF;
 IF EXISTS(SELECT 1 FROM transactions f WHERE f.household_id=NEW.household_id AND f.parent_transaction_id=NEW.transaction_id AND f.type='fee' AND ((f.status='posted' AND (NEW.operation='void' OR f.id IS DISTINCT FROM NEW.fee_id)) OR (f.status='void' AND EXISTS(SELECT 1 FROM account_movements m WHERE m.household_id=f.household_id AND m.transaction_id=f.id)))) THEN RAISE EXCEPTION 'transfer_result_invalid'; END IF;
 IF NOT EXISTS(SELECT 1 FROM audit_events WHERE id=NEW.audit_id AND household_id=NEW.household_id AND transaction_id=NEW.transaction_id AND details_json IS NOT NULL AND (NEW.operation='post' OR (jsonb_typeof(details_json::jsonb #> '{before}')='object' AND jsonb_typeof(details_json::jsonb #> '{after}')='object' AND (details_json::jsonb #>> '{after,version}')::bigint=NEW.version AND (details_json::jsonb #>> '{after,status}')=CASE WHEN NEW.operation='void' THEN 'void' ELSE 'posted' END))) THEN RAISE EXCEPTION 'transfer_result_invalid'; END IF;
 IF NEW.operation='post' AND NOT EXISTS(SELECT 1 FROM posting_requests p JOIN idempotency_keys k ON k.household_id=p.household_id AND k.member_id=p.member_id AND k.request_key=p.request_key WHERE p.id=NEW.claim_id AND p.household_id=NEW.household_id AND p.response_json IS NOT NULL AND json_valid(p.response_json) AND (p.response_json::jsonb #>> '{id}')=NEW.transaction_id AND (p.response_json::jsonb #>> '{householdId}')=NEW.household_id AND (p.response_json::jsonb #>> '{type}')='transfer' AND (p.response_json::jsonb #>> '{status}')='posted' AND (p.response_json::jsonb #>> '{version}')::bigint=NEW.version AND (p.response_json::jsonb #>> '{fromAccountId}') IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{fromAccountId}') AND (p.response_json::jsonb #>> '{toAccountId}') IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{toAccountId}') AND (p.response_json::jsonb #>> '{debitAmountMinor}') IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{debitAmountMinor}') AND (p.response_json::jsonb #>> '{creditAmountMinor}') IS NOT DISTINCT FROM (NEW.expected_json::jsonb #>> '{creditAmountMinor}') AND (p.response_json::jsonb #>> '{fee,id}') IS NOT DISTINCT FROM NEW.fee_id AND k.transaction_id=NEW.transaction_id) THEN RAISE EXCEPTION 'transfer_result_invalid'; END IF;

RETURN NEW; END $$;
CREATE TRIGGER transfer_result_checks_insert INSTEAD OF INSERT ON transfer_result_checks FOR EACH ROW EXECUTE FUNCTION transfer_result_assert();

CREATE VIEW refund_checks AS SELECT NULL::text household_id,NULL::text transaction_id,NULL::text purchase_id,NULL::bigint version,NULL::text operation,NULL::text before_json,NULL::text expected_json WHERE false;
CREATE FUNCTION refund_assert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN

 IF (NEW.operation NOT IN ('post','edit','void') OR NOT json_valid(NEW.before_json) OR NOT json_valid(NEW.expected_json)) THEN RAISE EXCEPTION 'refund_snapshot_invalid'; END IF;
 IF (NOT EXISTS (
  SELECT 1 FROM transactions p JOIN posting_details d ON d.household_id=p.household_id AND d.transaction_id=p.id
  WHERE p.household_id=NEW.household_id AND p.id=NEW.purchase_id AND p.type='expense' AND p.status='posted'
   AND p.version= (NEW.before_json::jsonb #>> '{purchase,version}')::bigint AND p.version<9007199254740991
   AND p.category_id IS NOT DISTINCT FROM (NEW.before_json::jsonb #>> '{purchase,categoryId}')
   AND EXISTS(SELECT 1 FROM categories c WHERE c.household_id=p.household_id AND c.id=p.category_id AND c.type='expense')
   AND d.amount_minor=CAST((NEW.before_json::jsonb #>> '{purchase,amountMinor}') AS BIGINT)
   AND d.currency IS NOT DISTINCT FROM (NEW.before_json::jsonb #>> '{purchase,currency}')
   AND d.exchange_rate IS NOT DISTINCT FROM (NEW.before_json::jsonb #>> '{purchase,exchangeRate}')
   AND d.exchange_rate_source IS NOT DISTINCT FROM (NEW.before_json::jsonb #>> '{purchase,exchangeRateSource}')
   AND d.rsd_equivalent_minor IS NOT DISTINCT FROM CAST((NEW.before_json::jsonb #>> '{purchase,rsdEquivalentMinor}') AS BIGINT)
   AND d.rsd_equivalent_minor IS NOT NULL AND (d.currency='RSD' OR d.exchange_rate IS NOT NULL)
 )) THEN RAISE EXCEPTION 'refund_purchase_conflict'; END IF;
 IF (jsonb_typeof(NEW.before_json::jsonb #> '{refunds}')<>'array' OR
 (SELECT count(*) FROM transactions r WHERE r.household_id=NEW.household_id AND r.parent_transaction_id=NEW.purchase_id AND r.type='refund')<>(SELECT count(*) FROM jsonb_array_elements(NEW.before_json::jsonb #> '{refunds}') AS elems(value)) OR
 EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.before_json::jsonb #> '{refunds}') AS j(value) WHERE NOT EXISTS (
  SELECT 1 FROM transactions r JOIN refund_details rd ON rd.household_id=r.household_id AND rd.transaction_id=r.id
  JOIN posting_details d ON d.household_id=r.household_id AND d.transaction_id=r.id
  WHERE r.household_id=NEW.household_id AND r.id=(j.value::jsonb #>> '{id}') AND r.parent_transaction_id=NEW.purchase_id AND r.type='refund' AND rd.purchase_transaction_id=NEW.purchase_id
   AND r.status IS NOT DISTINCT FROM (j.value::jsonb #>> '{status}') AND r.version= (j.value::jsonb #>> '{version}')::bigint
   AND rd.allocation_sequence=CAST((j.value::jsonb #>> '{sequence}') AS BIGINT)
   AND d.amount_minor=CAST((j.value::jsonb #>> '{amountMinor}') AS BIGINT)
   AND d.rsd_equivalent_minor IS NOT DISTINCT FROM CAST((j.value::jsonb #>> '{rsdEquivalentMinor}') AS BIGINT)
 )) OR (SELECT count(DISTINCT (value::jsonb #>> '{id}')) FROM jsonb_array_elements(NEW.before_json::jsonb #> '{refunds}') AS elems(value))<>(SELECT count(*) FROM jsonb_array_elements(NEW.before_json::jsonb #> '{refunds}') AS elems(value))
) THEN RAISE EXCEPTION 'refund_snapshot_conflict'; END IF;
 IF (NEW.operation<>'post' AND NOT EXISTS (SELECT 1 FROM transactions r JOIN refund_details rd ON rd.household_id=r.household_id AND rd.transaction_id=r.id WHERE r.household_id=NEW.household_id AND r.id=NEW.transaction_id AND r.type='refund' AND r.status='posted' AND r.version=NEW.version AND r.version<9007199254740991 AND r.parent_transaction_id=NEW.purchase_id AND rd.purchase_transaction_id=NEW.purchase_id)) THEN RAISE EXCEPTION 'refund_version_conflict'; END IF;
 IF (NEW.operation<>'post' AND (EXISTS(SELECT 1 FROM transactions WHERE household_id=NEW.household_id AND parent_transaction_id=NEW.transaction_id) OR EXISTS(SELECT 1 FROM reserve_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR EXISTS(SELECT 1 FROM import_drafts WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR EXISTS(SELECT 1 FROM receipt_items WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR EXISTS(SELECT 1 FROM import_references WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR (SELECT count(*) FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id)<>1)) THEN RAISE EXCEPTION 'refund_linked'; END IF;
 IF (NEW.operation<>'void' AND (CAST((NEW.expected_json::jsonb #>> '{amountMinor}') AS BIGINT) IS NULL OR CAST((NEW.expected_json::jsonb #>> '{amountMinor}') AS BIGINT) NOT BETWEEN 1 AND 9007199254740991 OR NOT EXISTS(SELECT 1 FROM accounts WHERE household_id=NEW.household_id AND id=(NEW.expected_json::jsonb #>> '{accountId}') AND status='active' AND currency=(NEW.before_json::jsonb #>> '{purchase,currency}')))) THEN RAISE EXCEPTION 'refund_account_or_amount_invalid'; END IF;
 IF (EXISTS(SELECT 1 FROM account_movements m JOIN accounts a ON a.household_id=m.household_id AND a.id=m.account_id WHERE m.household_id=NEW.household_id AND m.transaction_id=NEW.transaction_id AND a.status<>'active')) THEN RAISE EXCEPTION 'refund_account_or_amount_invalid'; END IF;
 IF ((SELECT COALESCE(SUM(d.amount_minor),0) FROM transactions r JOIN posting_details d ON d.household_id=r.household_id AND d.transaction_id=r.id WHERE r.household_id=NEW.household_id AND r.parent_transaction_id=NEW.purchase_id AND r.type='refund' AND r.status='posted' AND r.id<>NEW.transaction_id) + CASE WHEN NEW.operation='void' THEN 0 ELSE CAST((NEW.expected_json::jsonb #>> '{amountMinor}') AS BIGINT) END > CAST((NEW.before_json::jsonb #>> '{purchase,amountMinor}') AS BIGINT)) THEN RAISE EXCEPTION 'refund_ceiling_invalid'; END IF;
 IF (EXISTS(SELECT 1 FROM accounts a WHERE a.household_id=NEW.household_id AND (a.id=(NEW.expected_json::jsonb #>> '{accountId}') OR a.id IN (SELECT account_id FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id)) AND (
 (SELECT COALESCE(SUM(amount_minor),0) FROM account_movements m WHERE m.household_id=a.household_id AND m.account_id=a.id AND (m.transaction_id IS NULL OR m.transaction_id<>NEW.transaction_id)) + CASE WHEN NEW.operation<>'void' AND a.id=(NEW.expected_json::jsonb #>> '{accountId}') THEN CAST((NEW.expected_json::jsonb #>> '{amountMinor}') AS BIGINT) ELSE 0 END - (SELECT COALESCE(SUM(amount_minor),0) FROM reserve_movements v WHERE v.household_id=a.household_id AND v.account_id=a.id)<0 OR
 (SELECT COALESCE(SUM(amount_minor),0) FROM account_movements m WHERE m.household_id=a.household_id AND m.account_id=a.id AND (m.transaction_id IS NULL OR m.transaction_id<>NEW.transaction_id)) + CASE WHEN NEW.operation<>'void' AND a.id=(NEW.expected_json::jsonb #>> '{accountId}') THEN CAST((NEW.expected_json::jsonb #>> '{amountMinor}') AS BIGINT) ELSE 0 END>9007199254740991))) THEN RAISE EXCEPTION 'refund_balance_invalid'; END IF;

RETURN NEW; END $$;
CREATE TRIGGER refund_checks_insert INSTEAD OF INSERT ON refund_checks FOR EACH ROW EXECUTE FUNCTION refund_assert();

CREATE VIEW refund_result_checks AS SELECT NULL::text household_id,NULL::text transaction_id,NULL::text purchase_id,NULL::text operation,NULL::text before_json,NULL::text after_json,NULL::text claim_id WHERE false;
CREATE FUNCTION refund_result_assert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN

 IF (NOT json_valid(NEW.after_json) OR jsonb_typeof(NEW.after_json::jsonb #> '{refunds}')<>'array' OR jsonb_typeof(NEW.after_json::jsonb #> '{audits}')<>'array') THEN RAISE EXCEPTION 'refund_result_invalid'; END IF;
 IF (NOT EXISTS(SELECT 1 FROM transactions p JOIN posting_details d ON d.household_id=p.household_id AND d.transaction_id=p.id WHERE p.household_id=NEW.household_id AND p.id=NEW.purchase_id AND p.status='posted' AND p.type='expense' AND p.version=(NEW.after_json::jsonb #>> '{purchase,version}')::bigint AND p.category_id IS NOT DISTINCT FROM (NEW.after_json::jsonb #>> '{purchase,categoryId}') AND d.amount_minor=CAST((NEW.after_json::jsonb #>> '{purchase,amountMinor}') AS BIGINT) AND d.currency IS NOT DISTINCT FROM (NEW.after_json::jsonb #>> '{purchase,currency}') AND d.exchange_rate IS NOT DISTINCT FROM (NEW.after_json::jsonb #>> '{purchase,exchangeRate}') AND d.exchange_rate_source IS NOT DISTINCT FROM (NEW.after_json::jsonb #>> '{purchase,exchangeRateSource}') AND d.rsd_equivalent_minor IS NOT DISTINCT FROM CAST((NEW.after_json::jsonb #>> '{purchase,rsdEquivalentMinor}') AS BIGINT))) THEN RAISE EXCEPTION 'refund_result_invalid'; END IF;
 IF ((SELECT count(*) FROM transactions r WHERE r.household_id=NEW.household_id AND r.parent_transaction_id=NEW.purchase_id AND r.type='refund')<>(SELECT count(*) FROM jsonb_array_elements(NEW.after_json::jsonb #> '{refunds}') AS elems(value)) OR (SELECT count(DISTINCT (value::jsonb #>> '{id}')) FROM jsonb_array_elements(NEW.after_json::jsonb #> '{refunds}') AS elems(value))<>(SELECT count(*) FROM jsonb_array_elements(NEW.after_json::jsonb #> '{refunds}') AS elems(value)) OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.after_json::jsonb #> '{refunds}') AS j(value) WHERE NOT EXISTS (
 SELECT 1 FROM transactions r JOIN refund_details rd ON rd.household_id=r.household_id AND rd.transaction_id=r.id JOIN posting_details d ON d.household_id=r.household_id AND d.transaction_id=r.id
 WHERE r.household_id=NEW.household_id AND r.id=(j.value::jsonb #>> '{id}') AND r.type='refund' AND r.parent_transaction_id=NEW.purchase_id AND rd.purchase_transaction_id=NEW.purchase_id AND rd.allocation_sequence=CAST((j.value::jsonb #>> '{sequence}') AS BIGINT)
 AND r.status IS NOT DISTINCT FROM (j.value::jsonb #>> '{status}') AND r.version=(j.value::jsonb #>> '{version}')::bigint AND r.transaction_date IS NOT DISTINCT FROM (j.value::jsonb #>> '{transactionDate}') AND (r.status='void' OR r.category_id IS NOT DISTINCT FROM (NEW.after_json::jsonb #>> '{purchase,categoryId}')) AND r.merchant IS NOT DISTINCT FROM (j.value::jsonb #>> '{merchant}') AND r.note IS NOT DISTINCT FROM (j.value::jsonb #>> '{note}')
 AND d.account_id IS NOT DISTINCT FROM (j.value::jsonb #>> '{accountId}') AND d.amount_minor=CAST((j.value::jsonb #>> '{amountMinor}') AS BIGINT) AND (r.status='void' OR (d.currency IS NOT DISTINCT FROM (NEW.after_json::jsonb #>> '{purchase,currency}') AND d.exchange_rate IS NOT DISTINCT FROM (NEW.after_json::jsonb #>> '{purchase,exchangeRate}') AND d.exchange_rate_source IS NOT DISTINCT FROM (NEW.after_json::jsonb #>> '{purchase,exchangeRateSource}'))) AND d.rsd_equivalent_minor IS NOT DISTINCT FROM CAST((j.value::jsonb #>> '{rsdEquivalentMinor}') AS BIGINT)
 AND ((r.status='void' AND NOT EXISTS(SELECT 1 FROM account_movements m WHERE m.household_id=r.household_id AND m.transaction_id=r.id)) OR (r.status='posted' AND (SELECT count(*) FROM account_movements m WHERE m.household_id=r.household_id AND m.transaction_id=r.id)=1 AND EXISTS(SELECT 1 FROM account_movements m WHERE m.household_id=r.household_id AND m.transaction_id=r.id AND m.type='transaction' AND m.account_id=d.account_id AND m.currency=d.currency AND m.amount_minor=d.amount_minor AND m.rsd_equivalent_minor IS NOT DISTINCT FROM d.rsd_equivalent_minor AND m.exchange_rate IS NOT DISTINCT FROM d.exchange_rate AND m.exchange_rate_source IS NOT DISTINCT FROM d.exchange_rate_source AND m.movement_date=r.transaction_date)))
 ))) THEN RAISE EXCEPTION 'refund_result_invalid'; END IF;
 IF ((SELECT COALESCE(SUM(d.amount_minor),0) FROM transactions r JOIN posting_details d ON d.household_id=r.household_id AND d.transaction_id=r.id WHERE r.household_id=NEW.household_id AND r.parent_transaction_id=NEW.purchase_id AND r.type='refund' AND r.status='posted')>CAST((NEW.after_json::jsonb #>> '{purchase,amountMinor}') AS BIGINT)) THEN RAISE EXCEPTION 'refund_result_invalid'; END IF;
 IF (NOT EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.after_json::jsonb #> '{refunds}') AS j(value) WHERE (j.value::jsonb #>> '{id}')=NEW.transaction_id AND (j.value::jsonb #>> '{status}')=CASE WHEN NEW.operation='void' THEN 'void' ELSE 'posted' END) OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.after_json::jsonb #> '{audits}') AS j(value) WHERE (j.value::jsonb #>> '{transactionId}')=NEW.transaction_id) OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.after_json::jsonb #> '{audits}') AS j(value) WHERE (j.value::jsonb #>> '{transactionId}')=NEW.purchase_id) OR EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.after_json::jsonb #> '{audits}') AS j(value) WHERE NOT EXISTS(SELECT 1 FROM audit_events a WHERE a.household_id=NEW.household_id AND a.id=(j.value::jsonb #>> '{id}') AND a.transaction_id=(j.value::jsonb #>> '{transactionId}') AND a.actor_member_id IS NOT DISTINCT FROM (j.value::jsonb #>> '{actorMemberId}') AND a.action IS NOT DISTINCT FROM (j.value::jsonb #>> '{action}') AND a.details_json IS NOT DISTINCT FROM (j.value::jsonb #>> '{detailsJson}') AND json_valid(a.details_json) AND jsonb_typeof(a.details_json::jsonb #> '{after}')='object' AND (a.details_json::jsonb #>> '{after,version}')::bigint=(j.value::jsonb #>> '{version}')::bigint AND ((j.value::jsonb #>> '{beforeRequired}')::bigint=0 OR jsonb_typeof(a.details_json::jsonb #> '{before}')='object')))) THEN RAISE EXCEPTION 'refund_result_invalid'; END IF;
 IF (NOT json_valid(NEW.before_json) OR (NEW.after_json::jsonb #>> '{purchase,version}')::bigint<>(NEW.before_json::jsonb #>> '{purchase,version}')::bigint+1 OR EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.after_json::jsonb #> '{refunds}') AS a(value) JOIN jsonb_array_elements(NEW.before_json::jsonb #> '{refunds}') AS b(value) ON (a.value::jsonb #>> '{id}')=(b.value::jsonb #>> '{id}') WHERE (a.value::jsonb #>> '{rsdEquivalentMinor}') IS DISTINCT FROM (b.value::jsonb #>> '{rsdEquivalentMinor}') AND ((a.value::jsonb #>> '{version}')::bigint<>(b.value::jsonb #>> '{version}')::bigint+1 OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.after_json::jsonb #> '{audits}') AS x(value) WHERE (x.value::jsonb #>> '{transactionId}')=(a.value::jsonb #>> '{id}') AND (x.value::jsonb #>> '{version}')::bigint=(a.value::jsonb #>> '{version}')::bigint AND (x.value::jsonb #>> '{beforeRequired}')::bigint=1)))) THEN RAISE EXCEPTION 'refund_result_invalid'; END IF;
 IF (NEW.operation='post' AND NOT EXISTS(SELECT 1 FROM posting_requests p JOIN idempotency_keys k ON k.household_id=p.household_id AND k.member_id=p.member_id AND k.request_key=p.request_key WHERE p.id=NEW.claim_id AND p.household_id=NEW.household_id AND json_valid(p.response_json) AND (p.response_json::jsonb #>> '{id}')=NEW.transaction_id AND (p.response_json::jsonb #>> '{purchaseTransactionId}')=NEW.purchase_id AND (p.response_json::jsonb #>> '{type}')='refund' AND k.transaction_id=NEW.transaction_id)) THEN RAISE EXCEPTION 'refund_result_invalid'; END IF;

RETURN NEW; END $$;
CREATE TRIGGER refund_result_checks_insert INSTEAD OF INSERT ON refund_result_checks FOR EACH ROW EXECUTE FUNCTION refund_result_assert();

CREATE FUNCTION refund_purchase_snapshot_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM transactions r WHERE r.household_id=OLD.household_id AND r.parent_transaction_id=OLD.transaction_id AND r.type='refund' AND r.status='posted') AND (NEW.currency IS DISTINCT FROM OLD.currency OR NEW.exchange_rate IS DISTINCT FROM OLD.exchange_rate OR NEW.exchange_rate_source IS DISTINCT FROM OLD.exchange_rate_source) THEN RAISE EXCEPTION 'posting_refunds_conflict'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER refund_purchase_snapshot_guard BEFORE UPDATE ON posting_details FOR EACH ROW EXECUTE FUNCTION refund_purchase_snapshot_guard();

-- Trigger functions run under the caller's role with a fixed private search path.
DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='finance_app' LOOP
  EXECUTE format('ALTER FUNCTION %s SET search_path TO finance_app, pg_catalog',f.signature);
 END LOOP;
END $$;

-- The backend uses a privileged server-side DB role. Data API roles must not
-- be granted access to this private schema or its tables, views and routines.
REVOKE ALL ON ALL TABLES IN SCHEMA finance_app FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA finance_app FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA finance_app FROM PUBLIC;
DO $$ DECLARE role_name text; BEGIN
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('REVOKE ALL ON SCHEMA finance_app FROM %I',role_name);
   EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA finance_app FROM %I',role_name);
   EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA finance_app FROM %I',role_name);
   EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA finance_app FROM %I',role_name);
  END IF;
 END LOOP;
END $$;

COMMIT;
