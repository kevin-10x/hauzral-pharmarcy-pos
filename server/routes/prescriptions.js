import { first, all, run, json, authenticate, isMeaningfulAllergy } from '../utils/d1.js';

const ALLOWED_STATUSES = new Set(['active', 'partial', 'dispensed', 'expired', 'cancelled']);

async function getEnrichedPrescription(db, id) {
  const prescription = await first(
    db,
    `SELECT p.*,
            c.name as customer_name,
            c.phone as customer_phone,
            c.allergies as customer_allergies,
            c.insurance_provider as customer_insurance_provider,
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
  const action = parts[1] || '';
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
      where += ' AND (p.doctor_name LIKE ? OR p.diagnosis LIKE ? OR p.hospital LIKE ? OR c.name LIKE ? OR CAST(p.id AS TEXT) LIKE ?)';
      const term = `%${search}%`;
      params.push(term, term, term, term, term);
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
        `SELECT p.*,
                c.name as customer_name,
                c.phone as customer_phone,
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

    // Attach items for quick list display & one-click POS load
    const rxIds = rows.map((r) => r.id);
    const itemsByRx = new Map();
    if (rxIds.length > 0) {
      const placeholders = rxIds.map(() => '?').join(',');
      const allItems = await all(
        db,
        `SELECT pi.*,
                m.brand_name, m.generic_name, m.strength, m.dosage_form,
                m.default_selling_price as unit_price, m.vat_rate,
                COALESCE((SELECT SUM(b.quantity) FROM batches b WHERE b.medicine_id = m.id AND b.quantity > 0 AND b.expiry_date >= date('now')), 0) as total_stock
         FROM prescription_items pi
         JOIN medicines m ON m.id = pi.medicine_id
         WHERE pi.prescription_id IN (${placeholders})
         ORDER BY pi.id ASC`,
        rxIds
      );
      for (const item of allItems) {
        if (!itemsByRx.has(item.prescription_id)) itemsByRx.set(item.prescription_id, []);
        itemsByRx.get(item.prescription_id).push(item);
      }
    }

    const counts = { all: 0, active: 0, partial: 0, dispensed: 0, expired: 0, cancelled: 0 };
    for (const sc of statusCounts) {
      const key = sc.status;
      const cnt = Number(sc.count || 0);
      counts.all += cnt;
      if (Object.prototype.hasOwnProperty.call(counts, key)) counts[key] = cnt;
    }

    const prescriptions = rows.map((r) => ({
      ...r,
      has_allergy_alert: isMeaningfulAllergy(r.customer_allergies),
      items: itemsByRx.get(r.id) || [],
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

  if (method === 'GET' && segment) {
    const id = parseInt(segment, 10);
    if (isNaN(id)) return json({ error: 'Invalid prescription ID' }, 400);
    const enriched = await getEnrichedPrescription(db, id);
    if (!enriched) return json({ error: 'Prescription not found' }, 404);
    return json(enriched);
  }

  if (method === 'POST' && !segment) {
    const body = await request.json().catch(() => ({}));
    const {
      customer_id,
      doctor_name,
      doctor_license,
      hospital,
      prescription_date,
      diagnosis,
      notes,
      image,
      items,
      status = 'active',
    } = body;

    if (!doctor_name || !String(doctor_name).trim()) {
      return json({ error: 'Doctor name is required' }, 400);
    }

    const rxStatus = ALLOWED_STATUSES.has(String(status).toLowerCase()) ? String(status).toLowerCase() : 'active';
    const rxDate = prescription_date && String(prescription_date).trim()
      ? String(prescription_date).trim().split('T')[0]
      : new Date().toISOString().split('T')[0];

    if (customer_id) {
      const cust = await first(db, 'SELECT id FROM customers WHERE id = ? AND is_active = 1', [customer_id]);
      if (!cust) return json({ error: 'Selected patient was not found' }, 404);
    }

    const now = new Date().toISOString();
    const info = await run(
      db,
      `INSERT INTO prescriptions (customer_id, doctor_name, doctor_license, hospital, prescription_date, diagnosis, notes, image, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        customer_id || null,
        String(doctor_name).trim(),
        doctor_license ? String(doctor_license).trim() : null,
        hospital ? String(hospital).trim() : null,
        rxDate,
        diagnosis ? String(diagnosis).trim() : null,
        notes ? String(notes).trim() : null,
        image || null,
        rxStatus,
        now,
      ]
    );

    const prescriptionId = info.lastInsertRowid;

    if (items && Array.isArray(items)) {
      for (const item of items) {
        if (!item.medicine_id) continue;
        await run(
          db,
          `INSERT INTO prescription_items (prescription_id, medicine_id, dosage, frequency, duration, quantity_prescribed, quantity_dispensed, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            prescriptionId,
            Number(item.medicine_id),
            item.dosage || null,
            item.frequency || null,
            item.duration || null,
            Math.max(1, parseInt(item.quantity_prescribed, 10) || 1),
            Math.max(0, parseInt(item.quantity_dispensed, 10) || 0),
            item.notes || null,
          ]
        );
      }
    }

    const enriched = await getEnrichedPrescription(db, prescriptionId);
    return json(enriched, 201);
  }

  // PUT /prescriptions/:id/dispense (supports full or partial per-item dispensing)
  if ((method === 'PUT' || method === 'POST') && segment && action === 'dispense') {
    const id = parseInt(segment, 10);
    if (isNaN(id)) return json({ error: 'Invalid prescription ID' }, 400);

    const existing = await first(db, 'SELECT * FROM prescriptions WHERE id = ?', [id]);
    if (!existing) return json({ error: 'Prescription not found' }, 404);

    const body = await request.json().catch(() => ({}));
    const rxItems = await all(db, 'SELECT * FROM prescription_items WHERE prescription_id = ?', [id]);

    if (body && Array.isArray(body.items) && body.items.length > 0) {
      const updateMap = new Map(body.items.map((i) => [Number(i.id), i]));
      let allDone = rxItems.length > 0;
      let anyDone = false;

      for (const rxi of rxItems) {
        const update = updateMap.get(Number(rxi.id));
        let nextDispensed = Number(rxi.quantity_dispensed || 0);
        if (update && update.quantity_dispensed !== undefined) {
          const requested = Math.floor(Number(update.quantity_dispensed));
          if (!Number.isFinite(requested) || requested < 0) {
            return json({ error: 'Dispensed quantity must be a non-negative number' }, 400);
          }
          nextDispensed = Math.min(Number(rxi.quantity_prescribed || 0), requested);
          await run(db, 'UPDATE prescription_items SET quantity_dispensed = ? WHERE id = ?', [nextDispensed, rxi.id]);
        }
        if (nextDispensed > 0) anyDone = true;
        if (nextDispensed < Number(rxi.quantity_prescribed || 0)) allDone = false;
      }

      const nextStatus = allDone ? 'dispensed' : anyDone ? 'partial' : 'active';
      await run(db, 'UPDATE prescriptions SET status = ? WHERE id = ?', [nextStatus, id]);
    } else {
      // Full dispense
      await run(db, 'UPDATE prescription_items SET quantity_dispensed = quantity_prescribed WHERE prescription_id = ?', [id]);
      await run(db, "UPDATE prescriptions SET status = 'dispensed' WHERE id = ?", [id]);
    }

    const enriched = await getEnrichedPrescription(db, id);
    return json(enriched);
  }

  if (method === 'PUT' && segment && !action) {
    const id = parseInt(segment, 10);
    if (isNaN(id)) return json({ error: 'Invalid prescription ID' }, 400);

    const existing = await first(db, 'SELECT * FROM prescriptions WHERE id = ?', [id]);
    if (!existing) return json({ error: 'Prescription not found' }, 404);

    const body = await request.json().catch(() => ({}));
    const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

    let nextStatus = existing.status;
    if (has('status') && body.status) {
      const candidate = String(body.status).toLowerCase();
      if (!ALLOWED_STATUSES.has(candidate)) {
        return json({ error: 'Invalid prescription status' }, 400);
      }
      nextStatus = candidate;
    }

    const nextDoctor = has('doctor_name') ? String(body.doctor_name || '').trim() : existing.doctor_name;
    if (!nextDoctor) return json({ error: 'Doctor name is required' }, 400);

    const nextDate = has('prescription_date') && body.prescription_date
      ? String(body.prescription_date).trim().split('T')[0]
      : existing.prescription_date;

    await run(
      db,
      `UPDATE prescriptions SET
        customer_id = ?,
        doctor_name = ?,
        doctor_license = ?,
        hospital = ?,
        prescription_date = ?,
        diagnosis = ?,
        notes = ?,
        image = ?,
        status = ?
       WHERE id = ?`,
      [
        has('customer_id') ? (body.customer_id || null) : existing.customer_id,
        nextDoctor,
        has('doctor_license') ? (body.doctor_license ? String(body.doctor_license).trim() : null) : existing.doctor_license,
        has('hospital') ? (body.hospital ? String(body.hospital).trim() : null) : existing.hospital,
        nextDate,
        has('diagnosis') ? (body.diagnosis ? String(body.diagnosis).trim() : null) : existing.diagnosis,
        has('notes') ? (body.notes ? String(body.notes).trim() : null) : existing.notes,
        has('image') ? (body.image || null) : existing.image,
        nextStatus,
        id,
      ]
    );

    if (body.items && Array.isArray(body.items)) {
      const incomingIds = new Set(body.items.filter((it) => it.id).map((it) => Number(it.id)));
      const existingItems = await all(db, 'SELECT id FROM prescription_items WHERE prescription_id = ?', [id]);
      for (const ei of existingItems) {
        if (!incomingIds.has(Number(ei.id))) {
          await run(db, 'DELETE FROM prescription_items WHERE id = ? AND prescription_id = ?', [ei.id, id]);
        }
      }

      for (const item of body.items) {
        if (!item.medicine_id) continue;
        if (item.id) {
          await run(
            db,
            `UPDATE prescription_items SET
              medicine_id = ?,
              dosage = ?,
              frequency = ?,
              duration = ?,
              quantity_prescribed = ?,
              quantity_dispensed = ?,
              notes = ?
             WHERE id = ? AND prescription_id = ?`,
            [
              Number(item.medicine_id),
              item.dosage || null,
              item.frequency || null,
              item.duration || null,
              Math.max(1, parseInt(item.quantity_prescribed, 10) || 1),
              Math.max(0, parseInt(item.quantity_dispensed, 10) || 0),
              item.notes || null,
              Number(item.id),
              id,
            ]
          );
        } else {
          await run(
            db,
            `INSERT INTO prescription_items (prescription_id, medicine_id, dosage, frequency, duration, quantity_prescribed, quantity_dispensed, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              id,
              Number(item.medicine_id),
              item.dosage || null,
              item.frequency || null,
              item.duration || null,
              Math.max(1, parseInt(item.quantity_prescribed, 10) || 1),
              Math.max(0, parseInt(item.quantity_dispensed, 10) || 0),
              item.notes || null,
            ]
          );
        }
      }
    }

    const enriched = await getEnrichedPrescription(db, id);
    return json(enriched);
  }

  if (method === 'DELETE' && segment && !action) {
    const id = parseInt(segment, 10);
    if (isNaN(id)) return json({ error: 'Invalid prescription ID' }, 400);

    const existing = await first(db, 'SELECT id FROM prescriptions WHERE id = ?', [id]);
    if (!existing) return json({ error: 'Prescription not found' }, 404);

    const linkedSale = await first(db, 'SELECT id FROM sales WHERE prescription_id = ? LIMIT 1', [id]);
    if (linkedSale) {
      return json({ error: 'Cannot delete this prescription because it is linked to a completed sale. Mark it as Cancelled instead.' }, 409);
    }

    await run(db, 'DELETE FROM prescription_items WHERE prescription_id = ?', [id]);
    await run(db, 'DELETE FROM prescriptions WHERE id = ?', [id]);
    return json({ message: 'Prescription deleted' });
  }

  return json({ error: 'Not found' }, 404);
}
