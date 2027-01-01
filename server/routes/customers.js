import { first, all, run, json, authenticate } from '../utils/d1.js';

function cleanStr(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  const trimmed = String(val).trim();
  return trimmed === '' ? null : trimmed;
}

export async function customerRoutes(request, env, path, db) {
  const parts = path.split('/').filter(Boolean);
  const method = request.method;
  const segment = parts[0] || '';
  const url = new URL(request.url);
  const searchParams = url.searchParams;

  if (method === 'GET' && !segment) {
    const search = (searchParams.get('search') || '').trim();
    const filter = (searchParams.get('filter') || 'all').toLowerCase();
    const sort = (searchParams.get('sort') || 'name').toLowerCase();
    const page = Math.max(1, parseInt(searchParams.get('page')) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit')) || 50));
    const offset = (page - 1) * limit;

    let where = 'WHERE is_active = 1';
    const params = [];

    if (search) {
      where += ' AND (name LIKE ? OR phone LIKE ? OR email LIKE ? OR insurance_provider LIKE ? OR allergies LIKE ?)';
      const term = `%${search}%`;
      params.push(term, term, term, term, term);
    }

    const hasAllergySql =
      "allergies IS NOT NULL AND LOWER(TRIM(allergies)) NOT IN ('', 'none', 'none known', 'nil', 'n/a', 'na', 'no known allergies', 'nkda')";

    if (filter === 'insured') {
      where += " AND insurance_provider IS NOT NULL AND TRIM(insurance_provider) != ''";
    } else if (filter === 'allergies') {
      where += ` AND ${hasAllergySql}`;
    } else if (filter === 'loyalty') {
      where += ' AND COALESCE(loyalty_points, 0) > 0';
    }

    const orderMap = {
      name: 'name ASC',
      purchases: 'COALESCE(total_purchases, 0) DESC, name ASC',
      loyalty: 'COALESCE(loyalty_points, 0) DESC, name ASC',
      recent: 'created_at DESC, id DESC',
    };
    const orderBy = orderMap[sort] || 'name ASC';

    const countRow = await first(db, `SELECT COUNT(*) as total FROM customers ${where}`, params);
    const total = countRow ? countRow.total : 0;

    const statsRow = await first(
      db,
      `SELECT
        COUNT(*) as total_customers,
        SUM(CASE WHEN insurance_provider IS NOT NULL AND TRIM(insurance_provider) != '' THEN 1 ELSE 0 END) as insured_count,
        SUM(CASE WHEN ${hasAllergySql} THEN 1 ELSE 0 END) as allergy_count,
        SUM(CASE WHEN COALESCE(loyalty_points, 0) > 0 THEN 1 ELSE 0 END) as loyalty_members,
        COALESCE(SUM(loyalty_points), 0) as total_loyalty_points,
        COALESCE(SUM(total_purchases), 0) as total_revenue
       FROM customers
       WHERE is_active = 1`,
      []
    );

    const customers = await all(
      db,
      `SELECT * FROM customers ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    return json({
      customers,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      stats: {
        total_customers: Number(statsRow?.total_customers || 0),
        insured_count: Number(statsRow?.insured_count || 0),
        allergy_count: Number(statsRow?.allergy_count || 0),
        loyalty_members: Number(statsRow?.loyalty_members || 0),
        total_loyalty_points: Number(statsRow?.total_loyalty_points || 0),
        total_revenue: Number(statsRow?.total_revenue || 0),
      },
    });
  }

  if (method === 'GET' && segment) {
    const id = parseInt(segment);
    if (isNaN(id)) {
      return json({ error: 'Invalid ID' }, 400);
    }

    const customer = await first(db, 'SELECT * FROM customers WHERE id = ? AND is_active = 1', [id]);
    if (!customer) {
      return json({ error: 'Customer not found' }, 404);
    }

    const recentSales = await all(
      db,
      `SELECT id, total_amount, vat_amount, discount_amount, payment_method, status, created_at
       FROM sales WHERE customer_id = ?
       ORDER BY created_at DESC LIMIT 15`,
      [id]
    );

    const saleStats = await first(
      db,
      `SELECT COUNT(*) as total_orders, MAX(created_at) as last_visit
       FROM sales WHERE customer_id = ? AND status = 'completed'`,
      [id]
    );

    const prescriptions = await all(
      db,
      `SELECT p.id, p.doctor_name, p.hospital, p.prescription_date, p.diagnosis, p.status,
              COUNT(pi.id) as item_count
       FROM prescriptions p
       LEFT JOIN prescription_items pi ON pi.prescription_id = p.id
       WHERE p.customer_id = ?
       GROUP BY p.id
       ORDER BY p.created_at DESC
       LIMIT 15`,
      [id]
    );

    return json({
      ...customer,
      total_orders: Number(saleStats?.total_orders || 0),
      last_visit: saleStats?.last_visit || null,
      recent_sales: recentSales,
      prescriptions,
    });
  }

  if (method === 'POST' && !segment) {
    const authUser = await authenticate(request, env);
    if (!authUser) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const body = await request.json().catch(() => ({}));
    const name = cleanStr(body.name);
    const phone = cleanStr(body.phone);
    const email = cleanStr(body.email);
    const address = cleanStr(body.address);
    const date_of_birth = cleanStr(body.date_of_birth);
    const medical_notes = cleanStr(body.medical_notes);
    const allergies = cleanStr(body.allergies);
    const insurance_provider = cleanStr(body.insurance_provider);
    const insurance_number = cleanStr(body.insurance_number);

    if (!name) {
      return json({ error: 'Customer name is required' }, 400);
    }

    if (phone) {
      const dup = await first(db, 'SELECT id, name, is_active FROM customers WHERE phone = ?', [phone]);
      if (dup) {
        return json(
          {
            error: dup.is_active
              ? `A customer with phone ${phone} already exists (${dup.name}).`
              : `Phone ${phone} belongs to an inactive customer record (${dup.name}).`,
          },
          409
        );
      }
    }

    const now = new Date().toISOString();
    const info = await run(
      db,
      `INSERT INTO customers (name, phone, email, address, date_of_birth, medical_notes, allergies, loyalty_points, insurance_provider, insurance_number, total_purchases, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, 1, ?)`,
      [
        name, phone ?? null, email ?? null, address ?? null,
        date_of_birth ?? null, medical_notes ?? null, allergies ?? null,
        insurance_provider ?? null, insurance_number ?? null, now,
      ]
    );

    const customer = await first(db, 'SELECT * FROM customers WHERE id = ?', [info.lastInsertRowid]);
    return json(customer, 201);
  }

  if (method === 'PUT' && segment) {
    const authUser = await authenticate(request, env);
    if (!authUser) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const id = parseInt(segment);
    if (isNaN(id)) {
      return json({ error: 'Invalid ID' }, 400);
    }

    const existing = await first(db, 'SELECT * FROM customers WHERE id = ?', [id]);
    if (!existing) {
      return json({ error: 'Customer not found' }, 404);
    }

    const body = await request.json().catch(() => ({}));
    const nextName = body.name !== undefined ? cleanStr(body.name) : existing.name;
    const nextPhone = body.phone !== undefined ? cleanStr(body.phone) : existing.phone;

    if (!nextName) {
      return json({ error: 'Customer name cannot be empty' }, 400);
    }

    if (nextPhone && nextPhone !== existing.phone) {
      const dup = await first(db, 'SELECT id, name FROM customers WHERE phone = ? AND id != ?', [nextPhone, id]);
      if (dup) {
        return json({ error: `Another customer (${dup.name}) already uses phone ${nextPhone}.` }, 409);
      }
    }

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
        body.email !== undefined ? cleanStr(body.email) : existing.email,
        body.address !== undefined ? cleanStr(body.address) : existing.address,
        body.date_of_birth !== undefined ? cleanStr(body.date_of_birth) : existing.date_of_birth,
        body.medical_notes !== undefined ? cleanStr(body.medical_notes) : existing.medical_notes,
        body.allergies !== undefined ? cleanStr(body.allergies) : existing.allergies,
        body.insurance_provider !== undefined ? cleanStr(body.insurance_provider) : existing.insurance_provider,
        body.insurance_number !== undefined ? cleanStr(body.insurance_number) : existing.insurance_number,
        body.is_active !== undefined ? (body.is_active ? 1 : 0) : existing.is_active,
        id,
      ]
    );

    const customer = await first(db, 'SELECT * FROM customers WHERE id = ?', [id]);
    return json(customer);
  }

  if (method === 'DELETE' && segment) {
    const authUser = await authenticate(request, env);
    if (!authUser) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const id = parseInt(segment);
    if (isNaN(id)) {
      return json({ error: 'Invalid ID' }, 400);
    }

    const existing = await first(db, 'SELECT id FROM customers WHERE id = ?', [id]);
    if (!existing) {
      return json({ error: 'Customer not found' }, 404);
    }

    await run(db, 'UPDATE customers SET is_active = 0 WHERE id = ?', [id]);
    return json({ message: 'Customer deactivated' });
  }

  return json({ error: 'Not found' }, 404);
}

