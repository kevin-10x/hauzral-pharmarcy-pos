import { first, all, run, json, authenticate, isMeaningfulAllergy } from '../utils/d1.js';

const SORT_MAP = {
  name: 'name',
  total_purchases: 'total_purchases',
  loyalty_points: 'loyalty_points',
  created_at: 'created_at',
};

const ALLERGY_PLACEHOLDER_SQL = `
  allergies IS NOT NULL
  AND TRIM(allergies) != ''
  AND LOWER(TRIM(RTRIM(allergies, '.,;'))) NOT IN (
    'none', 'none known', 'no known allergies', 'no known drug allergies',
    'nkda', 'n/a', 'na', 'nil', 'no', '-', 'unknown', 'not known'
  )
`;

export async function customerRoutes(request, env, path, db) {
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
    const filter = (searchParams.get('filter') || 'all').toLowerCase();
    const sortByKey = searchParams.get('sort_by') || 'name';
    const sortColumn = SORT_MAP[sortByKey] || 'name';
    const sortDir = (searchParams.get('sort_dir') || 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
    const page = Math.max(1, parseInt(searchParams.get('page'), 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit'), 10) || 25));
    const offset = (page - 1) * limit;

    let where = 'WHERE is_active = 1';
    const params = [];

    if (search) {
      where += ' AND (name LIKE ? OR phone LIKE ? OR email LIKE ? OR insurance_provider LIKE ?)';
      const term = `%${search}%`;
      params.push(term, term, term, term);
    }

    if (filter === 'insured') {
      where += " AND insurance_provider IS NOT NULL AND TRIM(insurance_provider) != ''";
    } else if (filter === 'allergies') {
      where += ` AND (${ALLERGY_PLACEHOLDER_SQL})`;
    } else if (filter === 'loyalty') {
      where += ' AND COALESCE(loyalty_points, 0) > 0';
    }

    const [countRow, customers, summaryRow] = await Promise.all([
      first(db, `SELECT COUNT(*) as total FROM customers ${where}`, params),
      all(
        db,
        `SELECT c.id,c.name,c.phone,c.insurance_provider,c.loyalty_points,c.total_purchases,c.allergies,
                (SELECT COUNT(*) FROM prescriptions p WHERE p.customer_id = c.id) as prescription_count,
                (SELECT COUNT(*) FROM sales s WHERE s.customer_id = c.id AND s.status = 'completed') as purchase_count
         FROM customers c
         ${where}
         ORDER BY c.${sortColumn} ${sortDir}, c.id DESC
         LIMIT ? OFFSET ?`,
        [...params, limit, offset]
      ),
      first(
        db,
        `SELECT
           COUNT(*) as total_customers,
           SUM(CASE WHEN insurance_provider IS NOT NULL AND TRIM(insurance_provider) != '' THEN 1 ELSE 0 END) as insured_count,
           SUM(CASE WHEN ${ALLERGY_PLACEHOLDER_SQL} THEN 1 ELSE 0 END) as allergy_count,
           COALESCE(SUM(loyalty_points), 0) as total_loyalty_points
         FROM customers
         WHERE is_active = 1`
      ),
    ]);

    const total = countRow ? Number(countRow.total) : 0;
    const enriched = customers.map(({allergies,...c}) => ({
      ...c,
      has_allergy_alert: isMeaningfulAllergy(allergies),
    }));

    return json({
      customers: enriched,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      summary: {
        total_customers: Number(summaryRow?.total_customers || 0),
        insured_count: Number(summaryRow?.insured_count || 0),
        allergy_count: Number(summaryRow?.allergy_count || 0),
        total_loyalty_points: Number(summaryRow?.total_loyalty_points || 0),
      },
    });
  }

  if (method === 'GET' && segment && parts.length===1 && /^\d+$/.test(segment)) {
    const id = Number(segment);
    if (!Number.isSafeInteger(id)||id<1) return json({ error: 'Invalid customer ID' }, 400);

    const customer = await first(db, 'SELECT * FROM customers WHERE id = ? AND is_active = 1', [id]);
    if (!customer) return json({ error: 'Customer not found' }, 404);

    const [recentSales, prescriptions] = await Promise.all([
      all(
        db,
        `SELECT id, invoice_number, total_amount, subtotal, vat_amount, discount_amount, payment_method, status, created_at
         FROM sales
         WHERE customer_id = ? AND status = 'completed'
         ORDER BY created_at DESC
         LIMIT 25`,
        [id]
      ),
      all(
        db,
        `SELECT p.id,p.customer_id,p.doctor_name,p.hospital,p.prescription_date,p.status,p.created_at,
                (SELECT COUNT(*) FROM prescription_items pi WHERE pi.prescription_id = p.id) as item_count
         FROM prescriptions p
         WHERE p.customer_id = ?
         ORDER BY p.prescription_date DESC, p.created_at DESC
         LIMIT 25`,
        [id]
      ),
    ]);

    return json({
      ...customer,
      has_allergy_alert: isMeaningfulAllergy(customer.allergies),
      recent_sales: recentSales,
      prescriptions,
    });
  }

  if (method === 'POST' && !segment) {
    const body = await request.json().catch(() => ({}));
    const {
      name,
      phone,
      email,
      address,
      date_of_birth,
      medical_notes,
      allergies,
      insurance_provider,
      insurance_number,
    } = body;

    if (!name || !String(name).trim()) {
      return json({ error: 'Customer name is required' }, 400);
    }

    const cleanPhone = phone && String(phone).trim() ? String(phone).trim() : null;
    if (cleanPhone) {
      const existingPhone = await first(db, 'SELECT id, name FROM customers WHERE phone = ?', [cleanPhone]);
      if (existingPhone) {
        return json({ error: `A customer with phone number ${cleanPhone} already exists (${existingPhone.name}).` }, 409);
      }
    }

    const now = new Date().toISOString();
    const info = await run(
      db,
      `INSERT INTO customers (name, phone, email, address, date_of_birth, medical_notes, allergies, loyalty_points, insurance_provider, insurance_number, total_purchases, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, 1, ?)`,
      [
        String(name).trim(),
        cleanPhone,
        email && String(email).trim() ? String(email).trim() : null,
        address && String(address).trim() ? String(address).trim() : null,
        date_of_birth || null,
        medical_notes && String(medical_notes).trim() ? String(medical_notes).trim() : null,
        allergies && String(allergies).trim() ? String(allergies).trim() : null,
        insurance_provider && String(insurance_provider).trim() ? String(insurance_provider).trim() : null,
        insurance_number && String(insurance_number).trim() ? String(insurance_number).trim() : null,
        now,
      ]
    );

    const customer = await first(db, 'SELECT * FROM customers WHERE id = ?', [info.lastInsertRowid]);
    return json({ ...customer, has_allergy_alert: isMeaningfulAllergy(customer?.allergies) }, 201);
  }

  if (method === 'PUT' && segment) {
    const id = parseInt(segment, 10);
    if (isNaN(id)) return json({ error: 'Invalid customer ID' }, 400);

    const existing = await first(db, 'SELECT * FROM customers WHERE id = ?', [id]);
    if (!existing) return json({ error: 'Customer not found' }, 404);

    const body = await request.json().catch(() => ({}));
    const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

    const nextName = has('name') ? String(body.name || '').trim() : existing.name;
    if (!nextName) return json({ error: 'Customer name is required' }, 400);

    const nextPhone = has('phone')
      ? (body.phone && String(body.phone).trim() ? String(body.phone).trim() : null)
      : existing.phone;

    if (nextPhone && nextPhone !== existing.phone) {
      const dup = await first(db, 'SELECT id, name FROM customers WHERE phone = ? AND id != ?', [nextPhone, id]);
      if (dup) {
        return json({ error: `Phone number ${nextPhone} is already used by ${dup.name}.` }, 409);
      }
    }

    const opt = (key, fallback) => (has(key) ? (body[key] && String(body[key]).trim() ? String(body[key]).trim() : null) : fallback);

    await run(
      db,
      `UPDATE customers SET
        name = ?,
        phone = ?,
        email = ?,
        address = ?,
        date_of_birth = ?,
        medical_notes = ?,
        allergies = ?,
        insurance_provider = ?,
        insurance_number = ?,
        is_active = ?
       WHERE id = ?`,
      [
        nextName,
        nextPhone,
        opt('email', existing.email),
        opt('address', existing.address),
        has('date_of_birth') ? (body.date_of_birth || null) : existing.date_of_birth,
        opt('medical_notes', existing.medical_notes),
        opt('allergies', existing.allergies),
        opt('insurance_provider', existing.insurance_provider),
        opt('insurance_number', existing.insurance_number),
        has('is_active') ? (body.is_active ? 1 : 0) : existing.is_active,
        id,
      ]
    );

    const customer = await first(db, 'SELECT * FROM customers WHERE id = ?', [id]);
    return json({ ...customer, has_allergy_alert: isMeaningfulAllergy(customer?.allergies) });
  }

  if (method === 'DELETE' && segment) {
    const id = parseInt(segment, 10);
    if (isNaN(id)) return json({ error: 'Invalid customer ID' }, 400);

    const existing = await first(db, 'SELECT id FROM customers WHERE id = ?', [id]);
    if (!existing) return json({ error: 'Customer not found' }, 404);

    await run(db, 'UPDATE customers SET is_active = 0 WHERE id = ?', [id]);
    return json({ message: 'Customer deactivated' });
  }

  return json({ error: 'Not found' }, 404);
}
