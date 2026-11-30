-- Opaque random revisions change transactionally with every report dependency.
-- The cache must be bypassed if the row is missing. A new random token also
-- prevents a recreated household from inheriting an older household's cache.
CREATE TABLE household_report_revisions (
  household_id TEXT PRIMARY KEY NOT NULL,
  revision TEXT NOT NULL CHECK (length(revision)=32 AND revision NOT GLOB '*[^0-9a-f]*'),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
);

INSERT INTO household_report_revisions(household_id,revision)
SELECT id,lower(hex(randomblob(16))) FROM households;

CREATE TRIGGER household_report_revision_household_insert AFTER INSERT ON households
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(NEW.id,lower(hex(randomblob(16))));
END;

CREATE TRIGGER household_report_revision_accounts_insert AFTER INSERT ON accounts
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(NEW.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_accounts_delete AFTER DELETE ON accounts
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_accounts_update AFTER UPDATE ON accounts
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
  INSERT INTO household_report_revisions(household_id,revision)
  SELECT NEW.household_id,lower(hex(randomblob(16))) WHERE NEW.household_id<>OLD.household_id
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_account_movements_insert AFTER INSERT ON account_movements
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(NEW.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_account_movements_delete AFTER DELETE ON account_movements
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_account_movements_update AFTER UPDATE ON account_movements
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
  INSERT INTO household_report_revisions(household_id,revision)
  SELECT NEW.household_id,lower(hex(randomblob(16))) WHERE NEW.household_id<>OLD.household_id
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_reserve_movements_insert AFTER INSERT ON reserve_movements
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(NEW.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_reserve_movements_delete AFTER DELETE ON reserve_movements
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_reserve_movements_update AFTER UPDATE ON reserve_movements
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
  INSERT INTO household_report_revisions(household_id,revision)
  SELECT NEW.household_id,lower(hex(randomblob(16))) WHERE NEW.household_id<>OLD.household_id
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_transactions_insert AFTER INSERT ON transactions
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(NEW.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_transactions_delete AFTER DELETE ON transactions
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_transactions_update AFTER UPDATE ON transactions
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
  INSERT INTO household_report_revisions(household_id,revision)
  SELECT NEW.household_id,lower(hex(randomblob(16))) WHERE NEW.household_id<>OLD.household_id
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_categories_insert AFTER INSERT ON categories
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(NEW.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_categories_delete AFTER DELETE ON categories
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_categories_update AFTER UPDATE ON categories
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
  INSERT INTO household_report_revisions(household_id,revision)
  SELECT NEW.household_id,lower(hex(randomblob(16))) WHERE NEW.household_id<>OLD.household_id
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_posting_details_insert AFTER INSERT ON posting_details
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(NEW.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_posting_details_delete AFTER DELETE ON posting_details
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_posting_details_update AFTER UPDATE ON posting_details
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
  INSERT INTO household_report_revisions(household_id,revision)
  SELECT NEW.household_id,lower(hex(randomblob(16))) WHERE NEW.household_id<>OLD.household_id
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_transfer_details_insert AFTER INSERT ON transfer_details
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(NEW.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_transfer_details_delete AFTER DELETE ON transfer_details
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER household_report_revision_transfer_details_update AFTER UPDATE ON transfer_details
BEGIN
  INSERT INTO household_report_revisions(household_id,revision)
  VALUES(OLD.household_id,lower(hex(randomblob(16))))
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
  INSERT INTO household_report_revisions(household_id,revision)
  SELECT NEW.household_id,lower(hex(randomblob(16))) WHERE NEW.household_id<>OLD.household_id
  ON CONFLICT(household_id) DO UPDATE SET revision=excluded.revision;
END;
