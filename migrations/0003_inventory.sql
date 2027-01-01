-- Additive journal. No existing rows are transformed, deleted or seeded.
CREATE TABLE IF NOT EXISTS pharmacy_inventory_operations (
  request_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  fingerprint TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('stock_in','increase','decrease')),
  medicine_id INTEGER NOT NULL REFERENCES medicines(id),
  existing_batch_id INTEGER REFERENCES batches(id),
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  batch_number TEXT NOT NULL CHECK(length(trim(batch_number)) BETWEEN 1 AND 80),
  supplier_id INTEGER REFERENCES suppliers(id),
  external_receipt TEXT,
  expiry_date TEXT NOT NULL,
  purchase_price_minor INTEGER NOT NULL CHECK(purchase_price_minor BETWEEN 0 AND 100000000),
  selling_price_minor INTEGER NOT NULL CHECK(selling_price_minor BETWEEN 1 AND 100000000),
  quantity INTEGER NOT NULL CHECK(typeof(quantity)='integer' AND quantity BETWEEN 1 AND 100000),
  before_quantity INTEGER NOT NULL CHECK(typeof(before_quantity)='integer' AND before_quantity BETWEEN 0 AND 100000000),
  after_quantity INTEGER NOT NULL CHECK(typeof(after_quantity)='integer' AND after_quantity BETWEEN 0 AND 100000000),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 240),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(after_quantity=before_quantity+CASE WHEN operation='decrease' THEN -quantity ELSE quantity END),
  CHECK((operation='stock_in' AND supplier_id IS NOT NULL AND external_receipt IS NOT NULL
    AND length(external_receipt) BETWEEN 1 AND 120) OR
    (operation!='stock_in' AND existing_batch_id IS NOT NULL AND external_receipt IS NULL))
);
-- A delivery line is receipted once even by a different staff member or browser.
CREATE UNIQUE INDEX IF NOT EXISTS pharmacy_inventory_delivery_line ON pharmacy_inventory_operations
  (supplier_id,branch_id,medicine_id,upper(trim(batch_number)),external_receipt) WHERE operation='stock_in';
CREATE INDEX IF NOT EXISTS pharmacy_inventory_batch_lookup ON batches(medicine_id,upper(trim(batch_number)),branch_id);
CREATE INDEX IF NOT EXISTS pharmacy_inventory_batch_branch ON batches(medicine_id,branch_id,expiry_date,id);
CREATE INDEX IF NOT EXISTS pharmacy_inventory_actor ON pharmacy_inventory_operations(user_id,created_at);
-- Tombstone reserves a cancelled, unrecorded reference, preventing delayed requests from posting it.
CREATE TABLE IF NOT EXISTS pharmacy_inventory_abandoned (
  request_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER IF NOT EXISTS pharmacy_inventory_abandoned_validate
BEFORE INSERT ON pharmacy_inventory_abandoned
BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM pharmacy_inventory_operations WHERE request_id=NEW.request_id)
    THEN RAISE(ABORT,'inventory_already_recorded') END;
END;
CREATE TRIGGER IF NOT EXISTS pharmacy_inventory_abandoned_no_update
BEFORE UPDATE ON pharmacy_inventory_abandoned
BEGIN
  SELECT RAISE(ABORT,'immutable_inventory_cancellation');
END;
CREATE TRIGGER IF NOT EXISTS pharmacy_inventory_abandoned_no_delete
BEFORE DELETE ON pharmacy_inventory_abandoned
BEGIN
  SELECT RAISE(ABORT,'immutable_inventory_cancellation');
END;
CREATE TRIGGER IF NOT EXISTS pharmacy_inventory_no_update
BEFORE UPDATE ON pharmacy_inventory_operations
BEGIN
  SELECT RAISE(ABORT,'immutable_inventory_journal');
END;
CREATE TRIGGER IF NOT EXISTS pharmacy_inventory_no_delete
BEFORE DELETE ON pharmacy_inventory_operations
BEGIN
  SELECT RAISE(ABORT,'immutable_inventory_journal');
END;
CREATE TRIGGER IF NOT EXISTS pharmacy_inventory_validate
BEFORE INSERT ON pharmacy_inventory_operations
BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM pharmacy_inventory_abandoned WHERE request_id=NEW.request_id)
    THEN RAISE(ABORT,'inventory_reference_cancelled') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM users u JOIN pharmacy_staff_access a ON a.user_id=u.id
    JOIN pharmacy_installation p ON p.installation_id=a.installation_id
    WHERE u.id=NEW.user_id AND u.is_active=1 AND a.enabled=1 AND p.enabled=1
      AND u.role IN ('admin','manager','pharmacist')
  ) THEN RAISE(ABORT,'inventory_actor') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM branches b WHERE b.id=NEW.branch_id AND b.is_active=1
  ) THEN RAISE(ABORT,'inventory_branch') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM medicines m WHERE m.id=NEW.medicine_id AND m.is_active=1
      AND m.controlled_drug=0
  ) THEN RAISE(ABORT,'inventory_medicine') END;
  SELECT CASE WHEN NEW.operation='stock_in' AND NOT EXISTS (
    SELECT 1 FROM suppliers s WHERE s.id=NEW.supplier_id AND s.is_active=1
  ) THEN RAISE(ABORT,'inventory_supplier') END;
  SELECT CASE WHEN NEW.operation IN ('stock_in','increase') AND (
    date(NEW.expiry_date) IS NULL OR NEW.expiry_date<date('now') OR date(NEW.expiry_date)!=NEW.expiry_date
  ) THEN RAISE(ABORT,'inventory_expiry') END;
  SELECT CASE WHEN NEW.existing_batch_id IS NULL AND (
    NEW.before_quantity!=0 OR EXISTS (
      SELECT 1 FROM batches b WHERE b.medicine_id=NEW.medicine_id
      AND upper(trim(b.batch_number))=upper(trim(NEW.batch_number))
      AND (b.branch_id=NEW.branch_id OR b.branch_id IS NULL)
    )
  ) THEN RAISE(ABORT,'inventory_existing_lot') END;
  SELECT CASE WHEN NEW.existing_batch_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM batches b
    WHERE b.id=NEW.existing_batch_id AND b.medicine_id=NEW.medicine_id AND b.branch_id=NEW.branch_id
      AND upper(trim(b.batch_number))=upper(trim(NEW.batch_number))
      AND b.quantity=NEW.before_quantity AND b.expiry_date=NEW.expiry_date
      AND b.supplier_id IS NEW.supplier_id
      AND CAST(ROUND(b.purchase_price*100) AS INTEGER)=NEW.purchase_price_minor
      AND CAST(ROUND(b.selling_price*100) AS INTEGER)=NEW.selling_price_minor
      AND (NEW.operation='decrease' OR b.status='active')
  ) THEN RAISE(ABORT,'inventory_batch_changed') END;
  SELECT CASE WHEN NEW.operation='stock_in' AND NEW.existing_batch_id IS NOT NULL AND
    (SELECT COUNT(*) FROM batches WHERE medicine_id=NEW.medicine_id
      AND upper(trim(batch_number))=upper(trim(NEW.batch_number))
      AND (branch_id=NEW.branch_id OR branch_id IS NULL))!=1
    THEN RAISE(ABORT,'inventory_ambiguous_lot') END;
END;
-- SQLite trigger body and INSERT run as one atomic operation on D1, including the legacy inventory audit.
CREATE TRIGGER IF NOT EXISTS pharmacy_inventory_apply
AFTER INSERT ON pharmacy_inventory_operations
BEGIN
  INSERT INTO batches (medicine_id,batch_number,quantity,initial_quantity,purchase_price,selling_price,
    expiry_date,supplier_id,branch_id,status,created_at)
    SELECT NEW.medicine_id,NEW.batch_number,NEW.after_quantity,NEW.quantity,
      NEW.purchase_price_minor/100.0,NEW.selling_price_minor/100.0,NEW.expiry_date,
      NEW.supplier_id,NEW.branch_id,'active',NEW.created_at WHERE NEW.existing_batch_id IS NULL;
  UPDATE batches SET quantity=NEW.after_quantity,
    initial_quantity=CASE WHEN NEW.operation='stock_in' THEN initial_quantity+NEW.quantity ELSE initial_quantity END
    WHERE id=NEW.existing_batch_id;
  INSERT INTO inventory_adjustments (medicine_id,batch_id,adjustment_type,quantity,reason,user_id,created_at)
    SELECT NEW.medicine_id,id,NEW.operation,NEW.quantity,NEW.reason,NEW.user_id,NEW.created_at
    FROM batches WHERE (NEW.existing_batch_id IS NOT NULL AND id=NEW.existing_batch_id)
      OR (NEW.existing_batch_id IS NULL AND medicine_id=NEW.medicine_id AND branch_id=NEW.branch_id
        AND upper(trim(batch_number))=upper(trim(NEW.batch_number)));
END;
