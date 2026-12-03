ALTER TABLE feedback_screenshots ADD COLUMN issue_number INTEGER
  CHECK (issue_number > 0);
ALTER TABLE feedback_screenshots ADD COLUMN issue_checked_at INTEGER NOT NULL DEFAULT 0
  CHECK (issue_checked_at >= 0);

CREATE INDEX feedback_screenshots_issue_idx
  ON feedback_screenshots (issue_number, issue_checked_at)
  WHERE issue_number IS NOT NULL;
