-- Additive indexes supporting batch selection, inventory and receipts.
CREATE INDEX IF NOT EXISTS pharmacy_batches_medicine_branch_status_expiry ON batches(medicine_id,branch_id,status,expiry_date,id);
CREATE INDEX IF NOT EXISTS pharmacy_batches_medicine_quantity ON batches(medicine_id,quantity);
CREATE INDEX IF NOT EXISTS pharmacy_batches_expiry_quantity ON batches(expiry_date,quantity);
CREATE INDEX IF NOT EXISTS pharmacy_sales_created_status ON sales(created_at,status);
CREATE INDEX IF NOT EXISTS pharmacy_sales_staff ON sales(user_id,created_at);
CREATE INDEX IF NOT EXISTS pharmacy_sales_invoice_idx ON sales(invoice_number);
CREATE INDEX IF NOT EXISTS pharmacy_sale_items_sale ON sale_items(sale_id);
CREATE INDEX IF NOT EXISTS pharmacy_payments_sale ON payments(sale_id);
CREATE INDEX IF NOT EXISTS pharmacy_prescription_items_rx ON prescription_items(prescription_id);
CREATE INDEX IF NOT EXISTS pharmacy_medicines_active_name ON medicines(is_active,brand_name);
CREATE INDEX IF NOT EXISTS pharmacy_customers_active_name ON customers(is_active,name);
CREATE VIEW IF NOT EXISTS pharmacy_verified_sales AS
 SELECT sale_id FROM pharmacy_cash_intents WHERE sale_id IS NOT NULL
 UNION
 SELECT sale_id FROM pharmacy_retail_intents WHERE sale_id IS NOT NULL AND status='completed';
