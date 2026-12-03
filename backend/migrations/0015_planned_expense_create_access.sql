-- Existing rows predate creator tracking. Every new row must identify an active
-- member of the active household at the time of the insert.
ALTER TABLE planned_expenses ADD COLUMN created_by_member_id TEXT;

CREATE TRIGGER planned_expenses_create_access
BEFORE INSERT ON planned_expenses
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
