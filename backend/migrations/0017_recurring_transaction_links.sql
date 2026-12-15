-- Older recurring rules are expenses. A version guards edits against an
-- occurrence that was selected by the scheduler before the edit completed.
ALTER TABLE recurring_transactions ADD COLUMN type TEXT NOT NULL DEFAULT 'expense'
  CHECK (type IN ('expense', 'income'));
ALTER TABLE recurring_transactions ADD COLUMN version INTEGER NOT NULL DEFAULT 1
  CHECK (version BETWEEN 1 AND 9007199254740991);

CREATE UNIQUE INDEX recurring_transactions_household_id_key
  ON recurring_transactions (household_id, id);

CREATE TABLE recurring_transaction_occurrences (
  recurring_transaction_id TEXT NOT NULL,
  scheduled_date TEXT NOT NULL CHECK (
    length(CAST(scheduled_date AS BLOB)) = 10
    AND scheduled_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND substr(scheduled_date, 1, 4) <> '0000'
    AND date(scheduled_date, '+0 days') IS scheduled_date
  ),
  household_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (recurring_transaction_id, scheduled_date),
  UNIQUE (household_id, transaction_id),
  FOREIGN KEY (household_id, recurring_transaction_id)
    REFERENCES recurring_transactions (household_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (household_id, transaction_id)
    REFERENCES transactions (household_id, id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX recurring_transaction_occurrences_household_idx
  ON recurring_transaction_occurrences (household_id, recurring_transaction_id, scheduled_date);

-- Scheduler keys contain spaces, which manual transaction keys cannot contain.
-- Recover the original scheduled date from the persisted posting identity;
-- a transaction's merchant and transaction_date may have been edited later.
WITH scheduled_postings AS (
  SELECT r.id AS recurring_transaction_id,
    substr(k.request_key, length('recurring ' || r.id || ' ') + 1) AS scheduled_date,
    r.household_id, t.id AS transaction_id, t.created_at
  FROM recurring_transactions r
  JOIN idempotency_keys k
    ON k.household_id = r.household_id AND k.member_id = r.created_by_member_id
  JOIN transactions t
    ON t.household_id = k.household_id AND t.id = k.transaction_id
  WHERE substr(k.request_key, 1, length('recurring ' || r.id || ' '))
    = 'recurring ' || r.id || ' '
)
INSERT INTO recurring_transaction_occurrences (
  recurring_transaction_id, scheduled_date, household_id, transaction_id, created_at
)
SELECT recurring_transaction_id, scheduled_date, household_id, transaction_id, created_at
FROM scheduled_postings
WHERE length(CAST(scheduled_date AS BLOB)) = 10
  AND scheduled_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  AND substr(scheduled_date, 1, 4) <> '0000'
  AND date(scheduled_date, '+0 days') IS scheduled_date;
