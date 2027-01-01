-- Dedicated merchant-specific retail payments. Deliberately disabled until owner enrollment.
-- No existing records are changed. Run against isolated database before production.
CREATE TABLE IF NOT EXISTS pharmacy_retail_account (
  installation_id TEXT PRIMARY KEY REFERENCES pharmacy_installation(installation_id),
  merchant_id TEXT NOT NULL,
  key_binding TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1))
);
CREATE TABLE IF NOT EXISTS pharmacy_retail_intents (
  id TEXT PRIMARY KEY,
  installation_id TEXT NOT NULL REFERENCES pharmacy_retail_account(installation_id),
  merchant_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  email_binding TEXT NOT NULL,
  proof TEXT NOT NULL,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  channel TEXT NOT NULL CHECK(channel IN ('card','mobile_money')),
  invoice TEXT NOT NULL UNIQUE,
  subtotal_minor INTEGER NOT NULL CHECK(subtotal_minor>0),
  discount_minor INTEGER NOT NULL CHECK(discount_minor>=0),
  tax_minor INTEGER NOT NULL CHECK(tax_minor>=0),
  total_minor INTEGER NOT NULL CHECK(total_minor=subtotal_minor-discount_minor+tax_minor AND total_minor>0),
  status TEXT NOT NULL CHECK(status IN ('creating','pending','uncertain','completed','paid_review','reconciliation_required','released','late_paid_review')),
  checkout_cipher TEXT,
  provider_id TEXT UNIQUE,
  sale_id INTEGER UNIQUE REFERENCES sales(id),
  last_verify_at INTEGER NOT NULL DEFAULT 0,
  acknowledged_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id,request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS pharmacy_retail_one_active_intent ON pharmacy_retail_intents(user_id)
  WHERE status IN ('creating','pending','uncertain','paid_review') OR (status='completed' AND acknowledged_at IS NULL);
CREATE TABLE IF NOT EXISTS pharmacy_retail_claims (
  intent_id TEXT NOT NULL REFERENCES pharmacy_retail_intents(id),
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  medicine_id INTEGER NOT NULL REFERENCES medicines(id),
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  quantity INTEGER NOT NULL CHECK(quantity>0),
  unit_price_minor INTEGER NOT NULL CHECK(unit_price_minor>0),
  vat_basis_points INTEGER NOT NULL CHECK(vat_basis_points BETWEEN 0 AND 10000),
  discount_minor INTEGER NOT NULL CHECK(discount_minor>=0 AND discount_minor<=quantity*unit_price_minor),
  tax_minor INTEGER NOT NULL CHECK(tax_minor>=0),
  PRIMARY KEY(intent_id,batch_id)
);
CREATE TRIGGER IF NOT EXISTS pharmacy_retail_claim_validate
BEFORE INSERT ON pharmacy_retail_claims BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM pharmacy_retail_intents i JOIN batches b ON b.id=NEW.batch_id JOIN medicines m ON m.id=b.medicine_id
    JOIN branches br ON br.id=b.branch_id
    WHERE i.id=NEW.intent_id AND i.status='creating' AND i.branch_id=NEW.branch_id
      AND b.medicine_id=NEW.medicine_id AND b.branch_id=NEW.branch_id AND b.quantity>=NEW.quantity
      AND b.expiry_date>=date('now') AND b.status='active' AND br.is_active=1 AND m.is_active=1
      AND COALESCE(m.prescription_required,0)=0 AND COALESCE(m.controlled_drug,0)=0
      AND CAST(ROUND(CASE WHEN b.selling_price>0 THEN b.selling_price ELSE m.default_selling_price END*100) AS INTEGER)=NEW.unit_price_minor
      AND CAST(ROUND(m.vat_rate*100) AS INTEGER)=NEW.vat_basis_points
  ) THEN RAISE(ABORT,'stock_or_clinical_restriction') END;
END;
CREATE TRIGGER IF NOT EXISTS pharmacy_retail_claim_reserve
AFTER INSERT ON pharmacy_retail_claims BEGIN
  UPDATE batches SET quantity=quantity-NEW.quantity WHERE id=NEW.batch_id;
  INSERT INTO inventory_adjustments(medicine_id,batch_id,adjustment_type,quantity,reason,user_id,created_at)
    SELECT NEW.medicine_id,NEW.batch_id,'decrease',NEW.quantity,'Reserved for verified retail checkout '||NEW.intent_id,user_id,CURRENT_TIMESTAMP
    FROM pharmacy_retail_intents WHERE id=NEW.intent_id;
END;
CREATE TABLE IF NOT EXISTS pharmacy_retail_settlements (
  intent_id TEXT PRIMARY KEY REFERENCES pharmacy_retail_intents(id),
  provider_id TEXT NOT NULL UNIQUE,
  amount_minor INTEGER NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('card','mobile_money')),
  paid_at TEXT NOT NULL,
  verified_at INTEGER NOT NULL
);
-- Only server-verified provider success inserts a settlement. The trigger atomically executes ledger conversion.
CREATE TRIGGER IF NOT EXISTS pharmacy_retail_settle
AFTER INSERT ON pharmacy_retail_settlements BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM pharmacy_retail_intents i WHERE i.id=NEW.intent_id AND i.status IN ('creating','pending','uncertain','paid_review')
      AND i.total_minor=NEW.amount_minor AND i.channel=NEW.channel AND (i.provider_id IS NULL OR i.provider_id=NEW.provider_id)
  ) OR NOT EXISTS (SELECT 1 FROM pharmacy_retail_claims WHERE intent_id=NEW.intent_id)
  THEN RAISE(ABORT,'invalid_retail_settlement') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM pharmacy_retail_claims r JOIN batches b ON b.id=r.batch_id JOIN medicines m ON m.id=r.medicine_id
      JOIN branches br ON br.id=b.branch_id
    WHERE r.intent_id=NEW.intent_id AND (b.medicine_id!=r.medicine_id OR b.branch_id!=r.branch_id OR b.expiry_date<date('now')
      OR b.status!='active' OR m.is_active!=1 OR br.is_active!=1
      OR COALESCE(m.prescription_required,0)!=0 OR COALESCE(m.controlled_drug,0)!=0)
  ) THEN RAISE(ABORT,'paid_stock_review_required') END;
  INSERT INTO sales(customer_id,user_id,branch_id,prescription_id,subtotal,vat_amount,discount_amount,discount_type,total_amount,payment_method,amount_paid,change_amount,loyalty_points_earned,loyalty_points_redeemed,status,invoice_number,created_at)
  SELECT NULL,user_id,branch_id,NULL,subtotal_minor/100.0,tax_minor/100.0,discount_minor/100.0,'amount',total_minor/100.0,
    CASE channel WHEN 'mobile_money' THEN 'mpesa' ELSE 'card' END,total_minor/100.0,0,0,0,'completed',invoice,NEW.paid_at
  FROM pharmacy_retail_intents WHERE id=NEW.intent_id;
  UPDATE pharmacy_retail_intents SET sale_id=(SELECT id FROM sales WHERE invoice_number=pharmacy_retail_intents.invoice),provider_id=NEW.provider_id,status='completed',checkout_cipher=NULL
    WHERE id=NEW.intent_id;
  INSERT INTO sale_items(sale_id,medicine_id,batch_id,quantity,unit_price,discount,vat_rate,vat_amount,subtotal)
  SELECT i.sale_id,r.medicine_id,r.batch_id,r.quantity,r.unit_price_minor/100.0,r.discount_minor/100.0,r.vat_basis_points/100.0,r.tax_minor/100.0,r.quantity*r.unit_price_minor/100.0
    FROM pharmacy_retail_intents i JOIN pharmacy_retail_claims r ON r.intent_id=i.id WHERE i.id=NEW.intent_id;
  INSERT INTO payments(sale_id,amount,method,reference,status,created_at)
  SELECT sale_id,total_minor/100.0,CASE channel WHEN 'mobile_money' THEN 'mpesa' ELSE 'card' END,id,'completed',NEW.paid_at
    FROM pharmacy_retail_intents WHERE id=NEW.intent_id;
  INSERT INTO pharmacy_security_audit(user_id,event,occurred_at)
    SELECT user_id,'retail_payment_verified_and_sale_committed',NEW.verified_at FROM pharmacy_retail_intents WHERE id=NEW.intent_id;
END;

-- Release only after a manager requests a live merchant verification of a definitive non-success result.
-- A subsequent successful provider event on this reference must enter late-paid review, not fulfill the order.
CREATE TABLE IF NOT EXISTS pharmacy_retail_releases (
  intent_id TEXT PRIMARY KEY REFERENCES pharmacy_retail_intents(id),
  manager_id INTEGER NOT NULL REFERENCES users(id),
  verified_status TEXT NOT NULL CHECK(verified_status IN ('failed','abandoned','reversed')),
  released_at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS pharmacy_retail_release
AFTER INSERT ON pharmacy_retail_releases BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM pharmacy_retail_intents i WHERE i.id=NEW.intent_id AND i.status IN ('creating','pending','uncertain')
      AND i.sale_id IS NULL AND i.provider_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM pharmacy_retail_settlements WHERE intent_id=i.id)
  ) OR NOT EXISTS (
    SELECT 1 FROM users u JOIN pharmacy_staff_access a ON a.user_id=u.id
    WHERE u.id=NEW.manager_id AND u.is_active=1 AND a.enabled=1 AND u.role IN ('admin','manager')
  ) THEN RAISE(ABORT,'paid_or_unauthorized_reservation_release') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM pharmacy_retail_claims c JOIN batches b ON b.id=c.batch_id
    WHERE c.intent_id=NEW.intent_id AND (c.medicine_id!=b.medicine_id OR c.branch_id!=b.branch_id)
  ) THEN RAISE(ABORT,'reserved_batch_location_changed') END;
  UPDATE batches SET quantity=quantity+(SELECT quantity FROM pharmacy_retail_claims WHERE intent_id=NEW.intent_id AND batch_id=batches.id)
    WHERE id IN (SELECT batch_id FROM pharmacy_retail_claims WHERE intent_id=NEW.intent_id);
  INSERT INTO inventory_adjustments(medicine_id,batch_id,adjustment_type,quantity,reason,user_id,created_at)
  SELECT medicine_id,batch_id,'increase',quantity,'Released unfulfilled retail reservation '||intent_id,NEW.manager_id,CURRENT_TIMESTAMP
    FROM pharmacy_retail_claims WHERE intent_id=NEW.intent_id;
  UPDATE pharmacy_retail_intents SET status='released',checkout_cipher=NULL WHERE id=NEW.intent_id;
  INSERT INTO pharmacy_security_audit(user_id,event,occurred_at)
    VALUES(NEW.manager_id,'retail_reservation_released_after_verification',NEW.released_at);
END;
-- Enforce the cross-payment reservation interlock inside the same DB transaction (not just the UI).
CREATE TRIGGER IF NOT EXISTS pharmacy_cash_block_open_retail
BEFORE INSERT ON pharmacy_cash_intents BEGIN
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM pharmacy_retail_intents i WHERE i.user_id=NEW.user_id AND
      (i.status IN ('creating','pending','uncertain','paid_review') OR (i.status='completed' AND i.acknowledged_at IS NULL))
  ) THEN RAISE(ABORT,'unresolved_retail_checkout') END;
END;
