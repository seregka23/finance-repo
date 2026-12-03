CREATE TABLE recurring_transactions (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(CAST(id AS BLOB)) = 36
    AND id GLOB '????????-????-????-????-????????????'
    AND id NOT GLOB '*[^0-9A-Fa-f-]*'
    AND length(replace(id, '-', '')) = 32
  ),
  household_id TEXT NOT NULL,
  created_by_member_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (
    instr(title, char(0)) = 0 AND length(title) BETWEEN 1 AND 200
    AND title = trim(title, char(
      9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196,
      8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279
    ))
  ),
  amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  currency TEXT NOT NULL CHECK (currency IN ('RSD', 'EUR', 'RUB', 'USD')),
  exchange_rate TEXT CHECK (
    (currency = 'RSD' AND exchange_rate IS NULL)
    OR (currency <> 'RSD' AND exchange_rate IS NOT NULL
      AND instr(exchange_rate, char(0)) = 0
      AND exchange_rate NOT GLOB '*[^0-9.]*'
      AND exchange_rate NOT LIKE '%.%.%'
      AND exchange_rate NOT LIKE '.%'
      AND exchange_rate NOT LIKE '%.'
      AND length(replace(replace(exchange_rate, '0', ''), '.', '')) > 0)
  ),
  day_of_month INTEGER NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
  next_date TEXT NOT NULL CHECK (
    length(CAST(next_date AS BLOB)) = 10
    AND next_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND substr(next_date, 1, 4) <> '0000'
    AND date(next_date, '+0 days') IS next_date
  ),
  created_at TEXT NOT NULL,
  disabled_at TEXT,
  last_attempt_at INTEGER NOT NULL DEFAULT 0 CHECK (last_attempt_at >= 0),
  last_error TEXT,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, created_by_member_id) REFERENCES household_members(household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, account_id, currency) REFERENCES accounts(household_id, id, currency) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, category_id) REFERENCES categories(household_id, id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX recurring_transactions_due_idx
  ON recurring_transactions (next_date, id)
  WHERE disabled_at IS NULL;
CREATE INDEX recurring_transactions_household_idx
  ON recurring_transactions (household_id, created_at, id);

CREATE TRIGGER recurring_transactions_create_access
BEFORE INSERT ON recurring_transactions
WHEN NOT EXISTS (
  SELECT 1
  FROM household_members m
  JOIN households h ON h.id = m.household_id
  WHERE m.id = NEW.created_by_member_id
    AND m.household_id = NEW.household_id
    AND m.status = 'active'
    AND h.status = 'active'
)
BEGIN
  SELECT RAISE(ABORT, 'household_access_denied');
END;
