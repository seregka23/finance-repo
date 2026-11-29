BEGIN;
SET LOCAL search_path=finance_app,pg_catalog;
INSERT INTO households(id,name,created_at,updated_at) VALUES('h','Home','now','now');
INSERT INTO household_members(id,household_id,identity_subject,role,status,created_at,updated_at) VALUES('m','h','s','owner','active','now','now');
INSERT INTO accounts(id,household_id,name,type,currency,designation,created_at,updated_at) VALUES('a','h','Cash','cash','RSD','personal','now','now');
INSERT INTO account_movements(id,household_id,account_id,type,movement_date,amount_minor,currency,created_at) VALUES('o','h','a','opening_balance','2026-01-01',100,'RSD','now');
UPDATE accounts SET currency='EUR' WHERE id='a';
SET CONSTRAINTS ALL IMMEDIATE;
DO $$ BEGIN IF (SELECT currency FROM account_movements WHERE id='o')<>'EUR' THEN RAISE EXCEPTION 'currency propagation failed'; END IF; END $$;
INSERT INTO categories(id,household_id,name,type,created_at,updated_at) VALUES('c','h','Food','expense','now','now');
INSERT INTO transactions(id,household_id,type,transaction_date,category_id,author_member_id,created_at,updated_at) VALUES('tx','h','expense','2026-01-01','c','m','now','now');
INSERT INTO account_movements(id,household_id,account_id,transaction_id,type,movement_date,amount_minor,currency,created_at) VALUES('move','h','a','tx','transaction','2026-01-01',-10,'EUR','now');
DO $$ BEGIN IF (SELECT currency_locked FROM accounts WHERE id='a')<>1 THEN RAISE EXCEPTION 'lock failed'; END IF; BEGIN UPDATE accounts SET currency='RSD' WHERE id='a'; RAISE EXCEPTION 'locked currency changed'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'account_currency_locked' THEN RAISE; END IF; END; END $$;
INSERT INTO accounts(id,household_id,name,type,currency,designation,created_at,updated_at) VALUES('b','h','Cash2','cash','EUR','personal','now','now');
INSERT INTO transfer_checks(household_id,member_id,transaction_id,operation,expected_json) VALUES('h','m','t','post','{"fromAccountId":"a","toAccountId":"b","debitCurrency":"EUR","creditCurrency":"EUR","debitAmountMinor":"10","creditAmountMinor":"10"}');
INSERT INTO transactions(id,household_id,type,transaction_date,author_member_id,created_at,updated_at) VALUES('t','h','transfer','2026-01-01','m','now','now');
INSERT INTO transfer_details(transaction_id,household_id,from_account_id,to_account_id,debit_amount_minor,credit_amount_minor,debit_currency,credit_currency) VALUES('t','h','a','b',10,10,'EUR','EUR');
INSERT INTO account_movements(id,household_id,account_id,transaction_id,type,movement_date,amount_minor,currency,created_at) VALUES('t1','h','a','t','transaction','2026-01-01',-10,'EUR','now'),('t2','h','b','t','transaction','2026-01-01',10,'EUR','now');
INSERT INTO audit_events(id,household_id,actor_member_id,action,transaction_id,details_json,created_at) VALUES('au','h','m','transfer.posted','t','{}','now');
INSERT INTO posting_requests(id,household_id,member_id,request_key,payload,response_json) VALUES('claim','h','m','key','{}','{"id":"t","householdId":"h","type":"transfer","status":"posted","version":1,"fromAccountId":"a","toAccountId":"b","debitAmountMinor":"10","creditAmountMinor":"10","fee":null}');
INSERT INTO idempotency_keys(id,household_id,member_id,request_key,payload_hash,transaction_id,created_at) VALUES('keyid','h','m','key','hash','t','now');
INSERT INTO transfer_result_checks(household_id,transaction_id,version,operation,expected_json,audit_id,claim_id) VALUES('h','t',1,'post','{"fromAccountId":"a","toAccountId":"b","debitCurrency":"EUR","creditCurrency":"EUR","debitAmountMinor":"10","creditAmountMinor":"10","transactionDate":"2026-01-01","merchant":null,"note":null}','au','claim');
INSERT INTO posting_details(transaction_id,household_id,account_id,amount_minor,currency,rsd_equivalent_minor,exchange_rate,exchange_rate_source) VALUES('tx','h','a',10,'EUR',1200,'120','manual');
INSERT INTO refund_checks(household_id,transaction_id,purchase_id,operation,before_json,expected_json) VALUES('h','r','tx','post','{"purchase":{"version":1,"categoryId":"c","amountMinor":"10","currency":"EUR","exchangeRate":"120","exchangeRateSource":"manual","rsdEquivalentMinor":"1200"},"refunds":[]}','{"accountId":"a","amountMinor":"5"}');
INSERT INTO posting_checks(household_id,transaction_id,account_id,currency,category_id,type,amount_minor,operation) VALUES('h','tx','a','EUR','c','expense',-50,'post');
INSERT INTO household_access_checks(household_id,identity_subject,required_role) VALUES('h','s','member');
DO $$ BEGIN
 BEGIN INSERT INTO household_access_checks(household_id,identity_subject,required_role) VALUES('h','wrong','member'); RAISE EXCEPTION 'denied access accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'household_access_denied' THEN RAISE; END IF; END;
 BEGIN INSERT INTO category_selection_checks(household_id,category_id,usage) VALUES('h',NULL,'expense'); RAISE EXCEPTION 'invalid category accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'category_not_eligible' THEN RAISE; END IF; END;
 BEGIN INSERT INTO posting_result_checks(household_id,transaction_id,version,operation,expected_json) VALUES('h','missing',1,'post','{}'); RAISE EXCEPTION 'result accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'posting_result_invalid' THEN RAISE; END IF; END;
 BEGIN INSERT INTO posting_write_checks(changed) VALUES(0); RAISE EXCEPTION 'zero accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'posting_result_invalid' THEN RAISE; END IF; END;
 BEGIN INSERT INTO account_checks(household_id,account_id,version,operation,amount) VALUES('h','a',1,'adjust',-101); RAISE EXCEPTION 'overdraft accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'account_balance_invalid' THEN RAISE; END IF; END;
END $$;


INSERT INTO audit_events(id,household_id,actor_member_id,action,transaction_id,details_json,created_at) VALUES('pea','h','m','transaction.posted','tx','{}','now');
INSERT INTO posting_requests(id,household_id,member_id,request_key,payload,response_json) VALUES('pec','h','m','pekey','{}','{"id":"tx"}');
INSERT INTO idempotency_keys(id,household_id,member_id,request_key,payload_hash,transaction_id,created_at) VALUES('pek','h','m','pekey','hash','tx','now');
UPDATE account_movements SET rsd_equivalent_minor=-1200,exchange_rate='120',exchange_rate_source='manual' WHERE id='move';
INSERT INTO posting_result_checks(household_id,transaction_id,version,operation,expected_json,signed_amount,signed_rsd,positive_rsd,audit_id,claim_id) VALUES('h','tx',1,'post','{"type":"expense","transactionDate":"2026-01-01","categoryId":"c","merchant":null,"note":null,"accountId":"a","amountMinor":"10","currency":"EUR","exchangeRate":"120","exchangeRateSource":"manual"}',-10,-1200,1200,'pea','pec');
INSERT INTO transactions(id,household_id,type,transaction_date,category_id,author_member_id,parent_transaction_id,created_at,updated_at) VALUES('f','h','fee','2026-01-01','c','m','t','now','now');
INSERT INTO posting_details(transaction_id,household_id,account_id,amount_minor,currency,rsd_equivalent_minor,exchange_rate,exchange_rate_source) VALUES('f','h','a',2,'EUR',240,'120','manual');
INSERT INTO account_movements(id,household_id,account_id,transaction_id,type,movement_date,amount_minor,currency,rsd_equivalent_minor,exchange_rate,exchange_rate_source,created_at) VALUES('fm','h','a','f','transaction','2026-01-01',-2,'EUR',-240,'120','manual','now');
UPDATE transfer_details SET fee_transaction_id='f' WHERE transaction_id='t';
UPDATE posting_requests SET response_json='{"id":"t","householdId":"h","type":"transfer","status":"posted","version":1,"fromAccountId":"a","toAccountId":"b","debitAmountMinor":"10","creditAmountMinor":"10","fee":{"id":"f"}}' WHERE id='claim';
INSERT INTO transfer_result_checks(household_id,transaction_id,version,operation,expected_json,fee_id,fee_rsd,audit_id,claim_id) VALUES('h','t',1,'post','{"fromAccountId":"a","toAccountId":"b","debitCurrency":"EUR","creditCurrency":"EUR","debitAmountMinor":"10","creditAmountMinor":"10","transactionDate":"2026-01-01","merchant":null,"note":null,"fee":{"categoryId":"c","amountMinor":"2","exchangeRate":"120","exchangeRateSource":"manual"}}','f',240,'au','claim');

INSERT INTO reserves(id,household_id,account_id,name,created_at,updated_at) VALUES('res','h','a','Envelope','now','now');
INSERT INTO reserve_checks(household_id,reserve_id,account_id,operation,amount_minor) VALUES('h','res','a','allocation',20);
INSERT INTO reserve_movements(id,household_id,reserve_id,account_id,type,movement_date,amount_minor,created_at) VALUES('alloc','h','res','a','allocation','2026-01-01',20,'now');
INSERT INTO reserve_movement_result_checks(id,household_id,reserve_id,account_id,operation,amount_minor) VALUES('alloc','h','res','a','allocation',20);
INSERT INTO reserve_funding_managed(transaction_id,household_id) VALUES('tx','h');
INSERT INTO reserve_checks(household_id,reserve_id,account_id,transaction_id,operation,amount_minor) VALUES('h','res','a','tx','spend',5);
INSERT INTO reserve_movements(id,household_id,reserve_id,account_id,transaction_id,type,movement_date,amount_minor,created_at) VALUES('spend','h','res','a','tx','spend','2026-01-01',-5,'now');
INSERT INTO reserve_funding_result_checks(household_id,transaction_id,reserve_id,account_id,amount_minor) VALUES('h','tx','res','a',5);
UPDATE transactions SET version=2 WHERE id='tx';
INSERT INTO transactions(id,household_id,type,transaction_date,category_id,author_member_id,parent_transaction_id,created_at,updated_at) VALUES('r','h','refund','2026-01-02','c','m','tx','now','now');
INSERT INTO refund_details(transaction_id,household_id,purchase_transaction_id,allocation_sequence) VALUES('r','h','tx',1);
INSERT INTO posting_details(transaction_id,household_id,account_id,amount_minor,currency,rsd_equivalent_minor,exchange_rate,exchange_rate_source) VALUES('r','h','a',5,'EUR',600,'120','manual');
INSERT INTO account_movements(id,household_id,account_id,transaction_id,type,movement_date,amount_minor,currency,rsd_equivalent_minor,exchange_rate,exchange_rate_source,created_at) VALUES('rm','h','a','r','transaction','2026-01-02',5,'EUR',600,'120','manual','now');
INSERT INTO audit_events(id,household_id,actor_member_id,action,transaction_id,details_json,created_at) VALUES('ra','h','m','refund.posted','r','{"after":{"version":1}}','now'),('pa','h','m','purchase.updated','tx','{"after":{"version":2}}','now');
INSERT INTO posting_requests(id,household_id,member_id,request_key,payload,response_json) VALUES('rclaim','h','m','rkey','{}','{"id":"r","purchaseTransactionId":"tx","type":"refund"}');
INSERT INTO idempotency_keys(id,household_id,member_id,request_key,payload_hash,transaction_id,created_at) VALUES('rkeyid','h','m','rkey','hash','r','now');
INSERT INTO refund_result_checks(household_id,transaction_id,purchase_id,operation,before_json,after_json,claim_id) SELECT 'h','r','tx','post','{"purchase":{"version":1},"refunds":[]}', jsonb_build_object('purchase',jsonb_build_object('version',2,'categoryId','c','amountMinor','10','currency','EUR','exchangeRate','120','exchangeRateSource','manual','rsdEquivalentMinor','1200'),'refunds',jsonb_build_array(jsonb_build_object('id','r','sequence',1,'status','posted','version',1,'transactionDate','2026-01-02','merchant',null,'note',null,'accountId','a','amountMinor','5','rsdEquivalentMinor','600')),'audits',jsonb_build_array(jsonb_build_object('id','ra','transactionId','r','actorMemberId','m','action','refund.posted','detailsJson','{"after":{"version":1}}','version',1,'beforeRequired',0),jsonb_build_object('id','pa','transactionId','tx','actorMemberId','m','action','purchase.updated','detailsJson','{"after":{"version":2}}','version',2,'beforeRequired',0)))::text,'rclaim';


INSERT INTO import_drafts(id,household_id,author_member_id,source_type,source_hash,extracted_fields_json,created_at,updated_at) VALUES('draft','h','m','receipt','hash','{}','now','now');
DO $$ BEGIN
 BEGIN INSERT INTO receipt_items(id,household_id,import_draft_id,transaction_id,name,created_at) VALUES('rec','h','draft','tx','milk','now'); RAISE EXCEPTION 'unconfirmed receipt accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'receipt_draft_invalid' THEN RAISE; END IF; END;
 BEGIN UPDATE import_drafts SET status='confirmed',transaction_id='tx',confirmation_hash='bad' WHERE id='draft'; RAISE EXCEPTION 'bad hash accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'import_confirmation_invalid' THEN RAISE; END IF; END;
END $$;
UPDATE import_drafts SET status='confirmed',transaction_id='tx',confirmation_hash=repeat('a',64) WHERE id='draft';
INSERT INTO receipt_items(id,household_id,import_draft_id,transaction_id,name,created_at) VALUES('rec','h','draft','tx','milk','now');
DO $$ BEGIN BEGIN UPDATE import_drafts SET extracted_fields_json='{}' WHERE id='draft'; RAISE EXCEPTION 'confirmed draft changed'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'import_confirmed_immutable' THEN RAISE; END IF; END; END $$;

ROLLBACK;
