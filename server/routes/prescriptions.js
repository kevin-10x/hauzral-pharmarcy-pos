import { first, all, json, authenticate, isMeaningfulAllergy } from '../utils/d1.js';

const ALLOWED_STATUSES = new Set(['active', 'partial', 'dispensed', 'expired', 'cancelled']);

async function getEnrichedPrescription(db, id) {
  const prescription = await first(
    db,
    `SELECT p.id,p.customer_id,p.doctor_name,p.doctor_license,p.hospital,p.prescription_date,p.diagnosis,p.notes,p.status,p.created_at,
            c.name as customer_name,
            c.allergies as customer_allergies,
            (SELECT COUNT(*) FROM sales s WHERE s.prescription_id = p.id) as linked_sales_count
     FROM prescriptions p
     LEFT JOIN customers c ON c.id = p.customer_id
     WHERE p.id = ?`,
    [id]
  );
  if (!prescription) return null;

  const items = await all(
    db,
    `SELECT pi.*,
            m.brand_name,
            m.generic_name,
            m.strength,
            m.dosage_form,
            m.default_selling_price as unit_price,
            m.vat_rate,
            m.unit,
            COALESCE((SELECT SUM(b.quantity) FROM batches b WHERE b.medicine_id = m.id AND b.quantity > 0 AND b.expiry_date >= date('now')), 0) as total_stock
     FROM prescription_items pi
     JOIN medicines m ON m.id = pi.medicine_id
     WHERE pi.prescription_id = ?
     ORDER BY pi.id ASC`,
    [id]
  );

  return {
    ...prescription,
    has_allergy_alert: isMeaningfulAllergy(prescription.customer_allergies),
    items,
  };
}

export async function prescriptionRoutes(request, env, path, db) {
  const authUser = await authenticate(request, env);
  if (!authUser) {
    return json({ error: 'Unauthorized' }, 401);
  }

  const parts = path.split('/').filter(Boolean);
  const method = request.method;
  const segment = parts[0] || '';
  const url = new URL(request.url);
  const searchParams = url.searchParams;

  if (method === 'GET' && !segment) {
    const search = (searchParams.get('search') || '').trim();
    const status = (searchParams.get('status') || '').toLowerCase();
    const customerId = searchParams.get('customer_id');
    const page = Math.max(1, parseInt(searchParams.get('page'), 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit'), 10) || 50));
    const offset = (page - 1) * limit;

    let where = 'WHERE 1=1';
    const params = [];

    if (search) {
      where += ' AND (p.doctor_name LIKE ? OR p.hospital LIKE ? OR c.name LIKE ? OR CAST(p.id AS TEXT) LIKE ?)';
      const term = `%${search}%`;
      params.push(term, term, term, term);
    }
    if (status && status !== 'all' && ALLOWED_STATUSES.has(status)) {
      where += ' AND LOWER(p.status) = ?';
      params.push(status);
    }
    if (customerId) {
      where += ' AND p.customer_id = ?';
      params.push(parseInt(customerId, 10));
    }

    const [countRow, rows, statusCounts] = await Promise.all([
      first(
        db,
        `SELECT COUNT(*) as total FROM prescriptions p LEFT JOIN customers c ON c.id = p.customer_id ${where}`,
        params
      ),
      all(
        db,
        `SELECT p.id,p.customer_id,p.doctor_name,p.doctor_license,p.hospital,p.prescription_date,p.status,p.created_at,
                c.name as customer_name,
                    c.allergies as customer_allergies,
                (SELECT COUNT(*) FROM sales s WHERE s.prescription_id = p.id) as linked_sales_count,
                (SELECT COUNT(*) FROM prescription_items pi WHERE pi.prescription_id = p.id) as item_count
         FROM prescriptions p
         LEFT JOIN customers c ON c.id = p.customer_id
         ${where}
         ORDER BY p.prescription_date DESC, p.created_at DESC
         LIMIT ? OFFSET ?`,
        [...params, limit, offset]
      ),
      all(db, 'SELECT LOWER(status) as status, COUNT(*) as count FROM prescriptions GROUP BY LOWER(status)'),
    ]);

    const counts = { all: 0, active: 0, partial: 0, dispensed: 0, expired: 0, cancelled: 0 };
    for (const sc of statusCounts) {
      const key = sc.status;
      const cnt = Number(sc.count || 0);
      counts.all += cnt;
      if (Object.prototype.hasOwnProperty.call(counts, key)) counts[key] = cnt;
    }

    const prescriptions = rows.map(({customer_allergies,...r}) => ({
      ...r,
      has_allergy_alert: isMeaningfulAllergy(customer_allergies),
      items: [],
    }));

    const total = countRow ? Number(countRow.total) : 0;
    return json({
      prescriptions,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      counts,
    });
  }

  if (method === 'GET' && /^\d+$/.test(segment) && parts.length===1) {
    const id = parseInt(segment, 10);
    if (isNaN(id)) return json({ error: 'Invalid prescription ID' }, 400);
    const enriched = await getEnrichedPrescription(db, id);
    if (!enriched) return json({ error: 'Prescription not found' }, 404);
    if(env.PHARMACY_CLINICAL_MODE==='pharmacist-verified-v1'){
      const r=await first(db,'SELECT valid_until,(SELECT COUNT(*) FROM pharmacy_rx_dispenses d WHERE d.prescription_id=? AND d.sale_id IS NOT NULL) linked_sales_count FROM pharmacy_rx_registry WHERE prescription_id=?',[id,id]);
      if(r) {enriched.clinical_verified=true;enriched.valid_until=r.valid_until;enriched.linked_sales_count=r.linked_sales_count;}
    }
    return json(enriched);
  }

  // The legacy direct mutation implementation is intentionally removed.
  // All authorized clinical writes use the atomic clinical.js route.
  return json({ error:'Prescription changes require the verified clinical workflow.'},405);
}
