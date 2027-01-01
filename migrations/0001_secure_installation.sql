-- Additive security envelope. Run only against an isolated test DB first.
-- Production enrollment is deliberately empty. No existing clinical/financial rows are modified.
CREATE TABLE IF NOT EXISTS pharmacy_installation (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  installation_id TEXT NOT NULL UNIQUE,
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1))
);
CREATE TABLE IF NOT EXISTS pharmacy_staff_access (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  installation_id TEXT NOT NULL REFERENCES pharmacy_installation(installation_id),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  enrolled_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pharmacy_sessions (
  token_hash TEXT PRIMARY KEY,
  installation_id TEXT NOT NULL REFERENCES pharmacy_installation(installation_id),
  user_id INTEGER NOT NULL REFERENCES pharmacy_staff_access(user_id),
  expires_at INTEGER NOT NULL,
  locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0,1))
);
CREATE INDEX IF NOT EXISTS pharmacy_sessions_user ON pharmacy_sessions(user_id);
CREATE TABLE IF NOT EXISTS pharmacy_auth_limits (
  bucket TEXT PRIMARY KEY,
  hits INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pharmacy_security_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  event TEXT NOT NULL,
  occurred_at INTEGER NOT NULL
);
-- Exact idempotency is scoped to a pharmacy DB and cashier.
CREATE TABLE IF NOT EXISTS pharmacy_cash_intents (
  user_id INTEGER NOT NULL REFERENCES users(id),
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  invoice TEXT NOT NULL UNIQUE,
  sale_id INTEGER REFERENCES sales(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, request_id)
);
CREATE TABLE IF NOT EXISTS pharmacy_cash_claims (
  invoice TEXT NOT NULL REFERENCES pharmacy_cash_intents(invoice),
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  medicine_id INTEGER NOT NULL REFERENCES medicines(id),
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor>0),
  vat_basis_points INTEGER NOT NULL CHECK (vat_basis_points BETWEEN 0 AND 10000),
  PRIMARY KEY(invoice,batch_id)
);
-- A D1 batch executes as one transaction, and these assertions abort the entire batch on contested stock.
CREATE TRIGGER IF NOT EXISTS pharmacy_cash_claim_valid
BEFORE INSERT ON pharmacy_cash_claims
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM batches b JOIN medicines m ON m.id=b.medicine_id
    WHERE b.id=NEW.batch_id AND b.medicine_id=NEW.medicine_id AND b.branch_id=NEW.branch_id
      AND b.quantity>=NEW.quantity AND b.expiry_date>=date('now') AND b.status='active'
      AND CAST(ROUND(CASE WHEN b.selling_price>0 THEN b.selling_price ELSE m.default_selling_price END*100) AS INTEGER)=NEW.unit_price_minor
      AND CAST(ROUND(m.vat_rate*100) AS INTEGER)=NEW.vat_basis_points
      AND m.is_active=1 AND COALESCE(m.prescription_required,0)=0 AND COALESCE(m.controlled_drug,0)=0
  ) THEN RAISE(ABORT,'stock_or_clinical_restriction') END;
END;
CREATE TRIGGER IF NOT EXISTS pharmacy_cash_claim_apply
AFTER INSERT ON pharmacy_cash_claims
BEGIN
  UPDATE batches SET quantity=quantity-NEW.quantity WHERE id=NEW.batch_id;
END;
