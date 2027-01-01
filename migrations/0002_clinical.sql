-- Additive clinical ledger. No existing patient, prescription, stock or financial rows are rewritten.
-- Verify and enroll a qualified pharmacist independently; the application cannot enroll itself.
CREATE TABLE IF NOT EXISTS pharmacy_clinical_staff (
  user_id INTEGER PRIMARY KEY REFERENCES pharmacy_staff_access(user_id),
  license_number TEXT NOT NULL CHECK(length(trim(license_number))>0),
  verified_until TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1))
);
CREATE TABLE IF NOT EXISTS pharmacy_rx_create_intents (
  user_id INTEGER NOT NULL REFERENCES users(id),
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  source_reference_hash TEXT NOT NULL UNIQUE,
  prescription_id INTEGER UNIQUE REFERENCES prescriptions(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id,request_id)
);
CREATE TABLE IF NOT EXISTS pharmacy_rx_registry (
  prescription_id INTEGER PRIMARY KEY REFERENCES prescriptions(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  valid_until TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pharmacy_rx_dispenses (
  user_id INTEGER NOT NULL REFERENCES users(id),
  request_id TEXT NOT NULL,
  prescription_id INTEGER NOT NULL REFERENCES pharmacy_rx_registry(prescription_id),
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  fingerprint TEXT NOT NULL,
  invoice TEXT NOT NULL UNIQUE REFERENCES pharmacy_cash_intents(invoice),
  sale_id INTEGER UNIQUE REFERENCES sales(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id,request_id)
);
CREATE TABLE IF NOT EXISTS pharmacy_rx_claims (
  invoice TEXT NOT NULL REFERENCES pharmacy_rx_dispenses(invoice),
  item_id INTEGER NOT NULL REFERENCES prescription_items(id),
  medicine_id INTEGER NOT NULL REFERENCES medicines(id),
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  expected_dispensed INTEGER NOT NULL CHECK(expected_dispensed>=0),
  quantity INTEGER NOT NULL CHECK(quantity>0),
  unit_price_minor INTEGER NOT NULL CHECK(unit_price_minor>0),
  vat_basis_points INTEGER NOT NULL CHECK(vat_basis_points BETWEEN 0 AND 10000),
  PRIMARY KEY(invoice,item_id,batch_id)
);
-- Transaction assertions allow only registered authentic non-controlled prescriptions,
-- current verified pharmacists, active patients, exact branch/batch/price and non-expired stock.
CREATE TRIGGER IF NOT EXISTS pharmacy_rx_claim_valid
BEFORE INSERT ON pharmacy_rx_claims
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM pharmacy_rx_dispenses d
    JOIN pharmacy_rx_registry r ON r.prescription_id=d.prescription_id
    JOIN prescriptions p ON p.id=r.prescription_id
    JOIN customers c ON c.id=p.customer_id
    JOIN prescription_items i ON i.prescription_id=p.id
    JOIN medicines m ON m.id=i.medicine_id
    JOIN batches b ON b.id=NEW.batch_id AND b.medicine_id=m.id
    JOIN branches br ON br.id=b.branch_id
    JOIN pharmacy_clinical_staff cs ON cs.user_id=d.user_id
    JOIN pharmacy_staff_access a ON a.user_id=cs.user_id
    JOIN users u ON u.id=cs.user_id
    WHERE d.invoice=NEW.invoice AND i.id=NEW.item_id AND i.medicine_id=NEW.medicine_id
      AND u.role='pharmacist' AND u.is_active=1 AND a.enabled=1 AND cs.enabled=1
      AND cs.verified_until>=date('now','+3 hours') AND c.is_active=1
      AND p.status IN ('active','partial') AND r.valid_until>=date('now','+3 hours')
      AND p.prescription_date<=date('now','+3 hours')
      AND i.quantity_dispensed=NEW.expected_dispensed
      AND i.quantity_prescribed-i.quantity_dispensed>=NEW.quantity
      AND m.is_active=1 AND m.controlled_drug=0
      AND br.is_active=1 AND b.branch_id=d.branch_id AND b.status='active'
      AND b.expiry_date>date('now','+3 hours') AND b.quantity>=NEW.quantity
      AND CAST(ROUND(CASE WHEN b.selling_price>0 THEN b.selling_price ELSE m.default_selling_price END*100) AS INTEGER)=NEW.unit_price_minor
      AND CAST(ROUND(m.vat_rate*100) AS INTEGER)=NEW.vat_basis_points
  ) THEN RAISE(ABORT,'clinical_stock_or_authorization_changed') END;
END;
CREATE TRIGGER IF NOT EXISTS pharmacy_rx_claim_apply
AFTER INSERT ON pharmacy_rx_claims
BEGIN
  UPDATE batches SET quantity=quantity-NEW.quantity WHERE id=NEW.batch_id;
  UPDATE prescription_items SET quantity_dispensed=quantity_dispensed+NEW.quantity WHERE id=NEW.item_id;
  UPDATE prescriptions SET status=CASE WHEN NOT EXISTS (
    SELECT 1 FROM prescription_items WHERE prescription_id=prescriptions.id AND quantity_dispensed<quantity_prescribed
  ) THEN 'dispensed' ELSE 'partial' END
  WHERE id=(SELECT prescription_id FROM pharmacy_rx_dispenses WHERE invoice=NEW.invoice);
END;
-- Registration and cancellation are immutable, independently audited changes.
CREATE TABLE IF NOT EXISTS pharmacy_rx_closures (
  prescription_id INTEGER PRIMARY KEY REFERENCES pharmacy_rx_registry(prescription_id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 500),
  closed_at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS pharmacy_rx_close_valid BEFORE INSERT ON pharmacy_rx_closures
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM prescriptions p JOIN pharmacy_clinical_staff cs ON cs.user_id=NEW.user_id
    JOIN pharmacy_staff_access a ON a.user_id=cs.user_id JOIN users u ON u.id=cs.user_id
    WHERE p.id=NEW.prescription_id AND p.status IN ('active','partial')
      AND u.role='pharmacist' AND u.is_active=1 AND a.enabled=1 AND cs.enabled=1
      AND cs.verified_until>=date('now','+3 hours')
  ) THEN RAISE(ABORT,'clinical_close_conflict') END;
END;
CREATE TRIGGER IF NOT EXISTS pharmacy_rx_close_apply AFTER INSERT ON pharmacy_rx_closures
BEGIN
  UPDATE prescriptions SET status='cancelled' WHERE id=NEW.prescription_id;
END;
CREATE TRIGGER IF NOT EXISTS pharmacy_rx_registration_valid BEFORE INSERT ON pharmacy_rx_registry
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM prescriptions p JOIN customers c ON c.id=p.customer_id
    JOIN pharmacy_clinical_staff cs ON cs.user_id=NEW.user_id
    JOIN pharmacy_staff_access a ON a.user_id=cs.user_id JOIN users u ON u.id=cs.user_id
    WHERE p.id=NEW.prescription_id AND c.is_active=1 AND p.status='active'
      AND u.role='pharmacist' AND u.is_active=1 AND a.enabled=1 AND cs.enabled=1
      AND cs.verified_until>=date('now','+3 hours') AND NEW.valid_until>=date('now','+3 hours')
  ) THEN RAISE(ABORT,'clinical_registration_conflict') END;
END;
CREATE TRIGGER IF NOT EXISTS pharmacy_rx_registered_item_valid BEFORE INSERT ON prescription_items
WHEN EXISTS (SELECT 1 FROM pharmacy_rx_registry WHERE prescription_id=NEW.prescription_id)
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM medicines m WHERE m.id=NEW.medicine_id AND m.is_active=1 AND m.controlled_drug=0
      AND NEW.quantity_prescribed>0 AND NEW.quantity_dispensed=0
  ) THEN RAISE(ABORT,'clinical_item_conflict') END;
END;
