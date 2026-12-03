-- Planned amounts are stored in RSD minor units and do not affect the ledger.
CREATE TABLE planned_expenses (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(CAST(id AS BLOB)) = 36
    AND id GLOB '????????-????-????-????-????????????'
    AND id NOT GLOB '*[^0-9A-Fa-f-]*'
    AND length(replace(id, '-', '')) = 32
  ),
  household_id TEXT NOT NULL,
  month TEXT NOT NULL CHECK (
    length(CAST(month AS BLOB)) = 7
    AND month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'
    AND substr(month, 1, 4) <> '0000'
    AND substr(month, 6, 2) BETWEEN '01' AND '12'
  ),
  -- Match the whitespace removed by JavaScript String.trim().
  title TEXT NOT NULL CHECK (
    instr(title, char(0)) = 0 AND length(title) BETWEEN 1 AND 200
    AND title = trim(title, char(
      9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196,
      8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279
    ))
  ),
  amount_minor INTEGER NOT NULL CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (household_id, id),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX planned_expenses_household_month_idx
  ON planned_expenses (household_id, month, id);
