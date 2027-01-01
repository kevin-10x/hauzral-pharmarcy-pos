-- Apply exactly once ONLY to the reviewed legacy D1 schema missing these five
-- fields. Fresh installations already contain them, and must skip this file.
-- No historical financial values or patient records are backfilled.
ALTER TABLE medicines ADD COLUMN reorder_level INTEGER DEFAULT 10;
ALTER TABLE sales ADD COLUMN discount_type TEXT;
ALTER TABLE sales ADD COLUMN invoice_number TEXT;
ALTER TABLE sale_items ADD COLUMN vat_rate REAL;
ALTER TABLE sale_items ADD COLUMN vat_amount REAL;
-- The live database also lacked these empty app tables. Create without seeds.
CREATE TABLE IF NOT EXISTS cashier_shifts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, branch_id INTEGER,
 opening_float REAL NOT NULL DEFAULT 0, closing_cash REAL, expected_cash REAL,
 difference REAL, status TEXT NOT NULL DEFAULT 'open', opened_at DATETIME NOT NULL,
 closed_at DATETIME, notes TEXT
);
CREATE TABLE IF NOT EXISTS price_change_requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT, medicine_id INTEGER NOT NULL, requested_by INTEGER NOT NULL,
 reviewed_by INTEGER, old_selling_price REAL, new_selling_price REAL, old_purchase_price REAL,
 new_purchase_price REAL, status TEXT NOT NULL DEFAULT 'pending', reason TEXT,
 created_at DATETIME NOT NULL, reviewed_at DATETIME
);
