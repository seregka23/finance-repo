-- Refunds can inherit a fully missing conversion from a foreign-currency purchase.
DROP TRIGGER refund_checks_insert;
CREATE TRIGGER refund_checks_insert INSTEAD OF INSERT ON refund_checks BEGIN
 SELECT CASE WHEN NEW.operation NOT IN ('post','edit','void') OR NOT json_valid(NEW.before_json) OR NOT json_valid(NEW.expected_json) THEN RAISE(ABORT,'refund_snapshot_invalid') END;
 SELECT CASE WHEN NOT EXISTS (
  SELECT 1 FROM transactions p JOIN posting_details d ON d.household_id=p.household_id AND d.transaction_id=p.id
  WHERE p.household_id=NEW.household_id AND p.id=NEW.purchase_id AND p.type='expense' AND p.status='posted'
   AND p.version=json_extract(NEW.before_json,'$.purchase.version') AND p.version<9007199254740991
   AND p.category_id IS json_extract(NEW.before_json,'$.purchase.categoryId')
   AND EXISTS(SELECT 1 FROM categories c WHERE c.household_id=p.household_id AND c.id=p.category_id AND c.type='expense')
   AND d.amount_minor=CAST(json_extract(NEW.before_json,'$.purchase.amountMinor') AS INTEGER)
   AND d.currency IS json_extract(NEW.before_json,'$.purchase.currency')
   AND d.exchange_rate IS json_extract(NEW.before_json,'$.purchase.exchangeRate')
   AND d.exchange_rate_source IS json_extract(NEW.before_json,'$.purchase.exchangeRateSource')
   AND d.rsd_equivalent_minor IS CAST(json_extract(NEW.before_json,'$.purchase.rsdEquivalentMinor') AS INTEGER)
   AND (
    (d.rsd_equivalent_minor IS NOT NULL AND (d.currency='RSD' OR d.exchange_rate IS NOT NULL))
    OR (d.currency<>'RSD' AND d.rsd_equivalent_minor IS NULL
     AND d.exchange_rate IS NULL AND d.exchange_rate_source IS NULL)
   )
 ) THEN RAISE(ABORT,'refund_purchase_conflict') END;
 SELECT CASE WHEN json_type(NEW.before_json,'$.refunds')<>'array' OR
 (SELECT count(*) FROM transactions r WHERE r.household_id=NEW.household_id AND r.parent_transaction_id=NEW.purchase_id AND r.type='refund')<>(SELECT count(*) FROM json_each(NEW.before_json,'$.refunds')) OR
 EXISTS (SELECT 1 FROM json_each(NEW.before_json,'$.refunds') j WHERE NOT EXISTS (
  SELECT 1 FROM transactions r JOIN refund_details rd ON rd.household_id=r.household_id AND rd.transaction_id=r.id
  JOIN posting_details d ON d.household_id=r.household_id AND d.transaction_id=r.id
  WHERE r.household_id=NEW.household_id AND r.id=json_extract(j.value,'$.id') AND r.parent_transaction_id=NEW.purchase_id AND r.type='refund' AND rd.purchase_transaction_id=NEW.purchase_id
   AND r.status IS json_extract(j.value,'$.status') AND r.version=json_extract(j.value,'$.version')
   AND rd.allocation_sequence=CAST(json_extract(j.value,'$.sequence') AS INTEGER)
   AND d.amount_minor=CAST(json_extract(j.value,'$.amountMinor') AS INTEGER)
   AND d.rsd_equivalent_minor IS CAST(json_extract(j.value,'$.rsdEquivalentMinor') AS INTEGER)
 )) OR (SELECT count(DISTINCT json_extract(value,'$.id')) FROM json_each(NEW.before_json,'$.refunds'))<>(SELECT count(*) FROM json_each(NEW.before_json,'$.refunds'))
 THEN RAISE(ABORT,'refund_snapshot_conflict') END;
 SELECT CASE WHEN NEW.operation<>'post' AND NOT EXISTS (SELECT 1 FROM transactions r JOIN refund_details rd ON rd.household_id=r.household_id AND rd.transaction_id=r.id WHERE r.household_id=NEW.household_id AND r.id=NEW.transaction_id AND r.type='refund' AND r.status='posted' AND r.version=NEW.version AND r.version<9007199254740991 AND r.parent_transaction_id=NEW.purchase_id AND rd.purchase_transaction_id=NEW.purchase_id) THEN RAISE(ABORT,'refund_version_conflict') END;
 SELECT CASE WHEN NEW.operation<>'post' AND (EXISTS(SELECT 1 FROM transactions WHERE household_id=NEW.household_id AND parent_transaction_id=NEW.transaction_id) OR EXISTS(SELECT 1 FROM reserve_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR EXISTS(SELECT 1 FROM import_drafts WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR EXISTS(SELECT 1 FROM receipt_items WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR EXISTS(SELECT 1 FROM import_references WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id) OR (SELECT count(*) FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id)<>1) THEN RAISE(ABORT,'refund_linked') END;
 SELECT CASE WHEN NEW.operation<>'void' AND (CAST(json_extract(NEW.expected_json,'$.amountMinor') AS INTEGER) IS NULL OR CAST(json_extract(NEW.expected_json,'$.amountMinor') AS INTEGER) NOT BETWEEN 1 AND 9007199254740991 OR NOT EXISTS(SELECT 1 FROM accounts WHERE household_id=NEW.household_id AND id=json_extract(NEW.expected_json,'$.accountId') AND status='active' AND currency=json_extract(NEW.before_json,'$.purchase.currency'))) THEN RAISE(ABORT,'refund_account_or_amount_invalid') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM account_movements m JOIN accounts a ON a.household_id=m.household_id AND a.id=m.account_id WHERE m.household_id=NEW.household_id AND m.transaction_id=NEW.transaction_id AND a.status<>'active') THEN RAISE(ABORT,'refund_account_or_amount_invalid') END;
 SELECT CASE WHEN (SELECT COALESCE(SUM(d.amount_minor),0) FROM transactions r JOIN posting_details d ON d.household_id=r.household_id AND d.transaction_id=r.id WHERE r.household_id=NEW.household_id AND r.parent_transaction_id=NEW.purchase_id AND r.type='refund' AND r.status='posted' AND r.id<>NEW.transaction_id) + CASE WHEN NEW.operation='void' THEN 0 ELSE CAST(json_extract(NEW.expected_json,'$.amountMinor') AS INTEGER) END > CAST(json_extract(NEW.before_json,'$.purchase.amountMinor') AS INTEGER) THEN RAISE(ABORT,'refund_ceiling_invalid') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM accounts a WHERE a.household_id=NEW.household_id AND (a.id=json_extract(NEW.expected_json,'$.accountId') OR a.id IN (SELECT account_id FROM account_movements WHERE household_id=NEW.household_id AND transaction_id=NEW.transaction_id)) AND (
 (SELECT COALESCE(SUM(amount_minor),0) FROM account_movements m WHERE m.household_id=a.household_id AND m.account_id=a.id AND (m.transaction_id IS NULL OR m.transaction_id<>NEW.transaction_id)) + CASE WHEN NEW.operation<>'void' AND a.id=json_extract(NEW.expected_json,'$.accountId') THEN CAST(json_extract(NEW.expected_json,'$.amountMinor') AS INTEGER) ELSE 0 END - (SELECT COALESCE(SUM(amount_minor),0) FROM reserve_movements v WHERE v.household_id=a.household_id AND v.account_id=a.id)<0 OR
 (SELECT COALESCE(SUM(amount_minor),0) FROM account_movements m WHERE m.household_id=a.household_id AND m.account_id=a.id AND (m.transaction_id IS NULL OR m.transaction_id<>NEW.transaction_id)) + CASE WHEN NEW.operation<>'void' AND a.id=json_extract(NEW.expected_json,'$.accountId') THEN CAST(json_extract(NEW.expected_json,'$.amountMinor') AS INTEGER) ELSE 0 END>9007199254740991)) THEN RAISE(ABORT,'refund_balance_invalid') END;
END;
