import { first, all, run, json, authenticate } from '../utils/d1.js';

const ALLOWED_STATUSES = new Set(['active', 'partial', 'dispensed', 'expired', 'cancelled']);

function cleanStr(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  const trimmed = String(val).trim();
  return trimmed === '' ? null : trimmed;
}

async function fetchItemsWithStock(db, prescriptionId) {
  return all(
    db,
    `SELECT pi.*,
            m.brand_name,
            m.generic_name,
            m.strength,
            m.dosage_form,
            m.vat_rate,
            COALESCE(
              (SELECT b.selling_price FROM batches b WHERE b.medicine_id = m.id AND b.quantity > 0 ORDER BY b.expiry_date ASC LIMIT 1),
              m.default_selling_price,
              0
            ) as unit_price,
            COALESCE(
              (SELECT SUM(b.quantity) FROM batches b WHERE b.medicine_id = m.id AND b.quantity > 0),
              0
            ) as total_stock
     FROM prescription_items pi
     JOIN medicines m ON m.id = pi.medicine_id
     WHERE pi.prescription_id = ?
     ORDER BY pi.id ASC`,
    [prescriptionId]
  );
}

async function fetchEnrichedPrescription(db, id) {
  const rx = await first(
    db,
    `SELECT p.*,
            c.name as customer_name,
            c.phone as customer_phone,
            c.allergies as customer_allergies,
            c.insurance_provider as customer_insurance,
            c.insurance_number as customer_insurance_number
     FROM prescriptions p
     LEFT JOIN customers c ON c.id = p.customer_id
     WHERE p.id = ?`,
    [id]
  );
  if (!rx) return null;
  const items = await fetchItemsWithStock(db, id);
  return { ...rx, items };
}

export async function prescriptionRoutes(request, env, path, db) {
  const parts = path.split('/').filter(Boolean);
  const method = request.method;
  const segment = parts[0] || '';
  const action = parts[1] || '';
  const url = new URL(request.url);
  const searchParams = url.searchParams;

  if (method === 'GET' && !segment) {
    const search = (searchParams.get('search') || '').trim();
    const status = (searchParams.get('status') || '').toLowerCase();
    const sort = (searchParams.get('sort') || 'recent').toLowerCase();
    const page = Math.max(1, parseInt(searchParams.get('page')) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit')) || 50));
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

    const orderMap = {
      recent: 'p.created_at DESC, p.id DESC',
      oldest: 'p.created_at ASC, p.id ASC',
      date: 'p.prescription_date DESC, p.id DESC',
    };
    const orderBy = orderMap[sort] || 'p.created_at DESC, p.id DESC';

    const countRow = await first(
      db,
      `SELECT COUNT(*) as total FROM prescriptions p LEFT JOIN customers c ON c.id = p.customer_id ${where}`,
      params
    );
    const total = countRow ? countRow.total : 0;

    const statsRow = await first(
      db,
      `SELECT
        COUNT(*) as all_count,
        SUM(CASE WHEN LOWER(status) = 'active' THEN 1 ELSE 0 END) as active_count,
        SUM(CASE WHEN LOWER(status) = 'partial' THEN 1 ELSE 0 END) as partial_count,
        SUM(CASE WHEN LOWER(status) = 'dispensed' THEN 1 ELSE 0 END) as dispensed_count,
        SUM(CASE WHEN LOWER(status) = 'expired' THEN 1 ELSE 0 END) as expired_count,
        SUM(CASE WHEN LOWER(status) = 'cancelled' THEN 1 ELSE 0 END) as cancelled_count
       FROM prescriptions`,
      []
    );

    const prescriptions = await all(
      db,
      `SELECT p.*,
              c.name as customer_name,
              c.phone as customer_phone,
              c.allergies as customer_allergies,
              c.insurance_provider as customer_insurance
       FROM prescriptions p
       LEFT JOIN customers c ON c.id = p.customer_id
       ${where}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const prescriptionsWithItems = await Promise.all(
      prescriptions.map(async (rx) => {
        const items = await fetchItemsWithStock(db, rx.id);
        return { ...rx, items };
      })
    );

    return json({
      prescriptions: prescriptionsWithItems,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      stats: {
        all: Number(statsRow?.all_count || 0),
        active: Number(statsRow?.active_count || 0),
        partial: Number(statsRow?.partial_count || 0),
        dispensed: Number(statsRow?.dispensed_count || 0),
        expired: Number(statsRow?.expired_count || 0),
        cancelled: Number(statsRow?.cancelled_count || 0),
      },
    });
  }

  if (method === 'PUT' && segment && action === 'dispense') {
    const authUser = await authenticate(request, env);
    if (!authUser) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const id = parseInt(segment);
    if (isNaN(id)) {
      return json({ error: 'Invalid ID' }, 400);
    }

    const existing = await first(db, 'SELECT * FROM prescriptions WHERE id = ?', [id]);
    if (!existing) {
      return json({ error: 'Prescription not found' }, 404);
    }

    if (existing.status === 'cancelled' || existing.status === 'expired') {
      return json({ error: `Cannot dispense a ${existing.status} prescription` }, 400);
    }

    const body = await request.json().catch(() => ({}));

    if (body && Array.isArray(body.items) && body.items.length > 0) {
      for (const entry of body.items) {
        const itemId = parseInt(entry.id);
        if (isNaN(itemId)) continue;
        const itemRow = await first(
          db,
          'SELECT id, quantity_prescribed FROM prescription_items WHERE id = ? AND prescription_id = ?',
          [itemId, id]
        );
        if (!itemRow) continue;
        const maxQty = Math.max(0, Number(itemRow.quantity_prescribed || 0));
        const nextDispensed = Math.min(maxQty, Math.max(0, parseInt(entry.quantity_dispensed) || 0));
        await run(
          db,
          'UPDATE prescription_items SET quantity_dispensed = ? WHERE id = ? AND prescription_id = ?',
          [nextDispensed, itemId, id]
        );
      }

      const updatedItems = await all(
        db,
        'SELECT quantity_prescribed, quantity_dispensed FROM prescription_items WHERE prescription_id = ?',
        [id]
      );
      const allDispensed =
        updatedItems.length > 0 &&
        updatedItems.every((it) => Number(it.quantity_dispensed || 0) >= Number(it.quantity_prescribed || 0));
      const anyDispensed = updatedItems.some((it) => Number(it.quantity_dispensed || 0) > 0);
      const nextStatus = allDispensed ? 'dispensed' : anyDispensed ? 'partial' : 'active';
      await run(db, 'UPDATE prescriptions SET status = ? WHERE id = ?', [nextStatus, id]);
    } else {
      await run(db, "UPDATE prescriptions SET status = 'dispensed' WHERE id = ?", [id]);
      await run(
        db,
        'UPDATE prescription_items SET quantity_dispensed = quantity_prescribed WHERE prescription_id = ?',
        [id]
      );
    }

    const enriched = await fetchEnrichedPrescription(db, id);
    return json(enriched);
  }

  if (method === 'PUT' && segment && action === 'status') {
    const authUser = await authenticate(request, env);
    if (!authUser) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const id = parseInt(segment);
    if (isNaN(id)) {
      return json({ error: 'Invalid ID' }, 400);
    }

    const existing = await first(db, 'SELECT id FROM prescriptions WHERE id = ?', [id]);
    if (!existing) {
      return json({ error: 'Prescription not found' }, 404);
    }

    const body = await request.json().catch(() => ({}));
    const nextStatus = String(body.status || '').toLowerCase();
    if (!ALLOWED_STATUSES.has(nextStatus)) {
      return json({ error: 'Invalid status value' }, 400);
    }

    await run(db, 'UPDATE prescriptions SET status = ? WHERE id = ?', [nextStatus, id]);
    const enriched = await fetchEnrichedPrescription(db, id);
    return json(enriched);
  }

  if (method === 'GET' && segment) {
    const id = parseInt(segment);
    if (isNaN(id)) {
      return json({ error: 'Invalid ID' }, 400);
    }

    const enriched = await fetchEnrichedPrescription(db, id);
    if (!enriched) {
      return json({ error: 'Prescription not found' }, 404);
    }
    return json(enriched);
  }

  if (method === 'POST' && !segment) {
    const authUser = await authenticate(request, env);
    if (!authUser) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const body = await request.json().catch(() => ({}));
    const doctor_name = cleanStr(body.doctor_name);
    if (!doctor_name) {
      return json({ error: 'Doctor name is required' }, 400);
    }

    const validItems = Array.isArray(body.items)
      ? body.items.filter((it) => it && Number(it.medicine_id) > 0)
      : [];
    if (validItems.length === 0) {
      return json({ error: 'At least one medicine is required' }, 400);
    }

    const now = new Date().toISOString();
    const rawDate = cleanStr(body.prescription_date);
    const prescription_date = rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : now.split('T')[0];

    const customer_id = body.customer_id ? parseInt(body.customer_id) || null : null;
    let notes = cleanStr(body.notes);

    // Preserve walk-in patient contact details in notes when no customer record is linked
    const walkInName = !customer_id ? cleanStr(body.patient_name) : null;
    const walkInPhone = !customer_id ? cleanStr(body.patient_phone) : null;
    if (walkInName || walkInPhone) {
      const walkInTag = `Walk-in patient: ${[walkInName, walkInPhone].filter(Boolean).join(' · ')}`;
      notes = notes ? `${walkInTag}\n${notes}` : walkInTag;
    }

    const info = await run(
      db,
      `INSERT INTO prescriptions (customer_id, doctor_name, doctor_license, hospital, prescription_date, diagnosis, notes, image, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      [
        customer_id,
        doctor_name,
        cleanStr(body.doctor_license) ?? null,
        cleanStr(body.hospital) ?? null,
        prescription_date,
        cleanStr(body.diagnosis) ?? null,
        notes ?? null,
        cleanStr(body.image) ?? null,
        now,
      ]
    );

    const prescriptionId = info.lastInsertRowid;

    for (const item of validItems) {
      const qtyPrescribed = Math.max(1, parseInt(item.quantity_prescribed) || 1);
      const qtyDispensed = Math.min(qtyPrescribed, Math.max(0, parseInt(item.quantity_dispensed) || 0));
      await run(
        db,
        `INSERT INTO prescription_items (prescription_id, medicine_id, dosage, frequency, duration, quantity_prescribed, quantity_dispensed, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          prescriptionId,
          parseInt(item.medicine_id),
          cleanStr(item.dosage) ?? null,
          cleanStr(item.frequency) ?? null,
          cleanStr(item.duration) ?? null,
          qtyPrescribed,
          qtyDispensed,
          cleanStr(item.notes) ?? null,
        ]
      );
    }

    const enriched = await fetchEnrichedPrescription(db, prescriptionId);
    return json(enriched, 201);
  }

  if (method === 'PUT' && segment && !action) {
    const authUser = await authenticate(request, env);
    if (!authUser) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const id = parseInt(segment);
    if (isNaN(id)) {
      return json({ error: 'Invalid ID' }, 400);
    }

    const existing = await first(db, 'SELECT * FROM prescriptions WHERE id = ?', [id]);
    if (!existing) {
      return json({ error: 'Prescription not found' }, 404);
    }

    const body = await request.json().catch(() => ({}));
    const nextDoctor = body.doctor_name !== undefined ? cleanStr(body.doctor_name) : existing.doctor_name;
    if (!nextDoctor) {
      return json({ error: 'Doctor name cannot be empty' }, 400);
    }

    const nextStatus =
      body.status !== undefined && ALLOWED_STATUSES.has(String(body.status).toLowerCase())
        ? String(body.status).toLowerCase()
        : existing.status;

    const rawDate = body.prescription_date !== undefined ? cleanStr(body.prescription_date) : existing.prescription_date;
    const nextDate = rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : existing.prescription_date;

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
        body.customer_id !== undefined ? (body.customer_id ? parseInt(body.customer_id) || null : null) : existing.customer_id,
        nextDoctor,
        body.doctor_license !== undefined ? cleanStr(body.doctor_license) : existing.doctor_license,
        body.hospital !== undefined ? cleanStr(body.hospital) : existing.hospital,
        nextDate,
        body.diagnosis !== undefined ? cleanStr(body.diagnosis) : existing.diagnosis,
        body.notes !== undefined ? cleanStr(body.notes) : existing.notes,
        body.image !== undefined ? cleanStr(body.image) : existing.image,
        nextStatus,
        id,
      ]
    );

    if (body.replace_items === true && Array.isArray(body.items)) {
      const validItems = body.items.filter((it) => it && Number(it.medicine_id) > 0);
      await run(db, 'DELETE FROM prescription_items WHERE prescription_id = ?', [id]);
      for (const item of validItems) {
        const qtyPrescribed = Math.max(1, parseInt(item.quantity_prescribed) || 1);
        const qtyDispensed = Math.min(qtyPrescribed, Math.max(0, parseInt(item.quantity_dispensed) || 0));
        await run(
          db,
          `INSERT INTO prescription_items (prescription_id, medicine_id, dosage, frequency, duration, quantity_prescribed, quantity_dispensed, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            parseInt(item.medicine_id),
            cleanStr(item.dosage) ?? null,
            cleanStr(item.frequency) ?? null,
            cleanStr(item.duration) ?? null,
            qtyPrescribed,
            qtyDispensed,
            cleanStr(item.notes) ?? null,
          ]
        );
      }
    } else if (Array.isArray(body.items)) {
      for (const item of body.items) {
        if (item.id) {
          await run(
            db,
            `UPDATE prescription_items SET
              dosage = COALESCE(?, dosage),
              frequency = COALESCE(?, frequency),
              duration = COALESCE(?, duration),
              quantity_prescribed = COALESCE(?, quantity_prescribed),
              quantity_dispensed = COALESCE(?, quantity_dispensed),
              notes = COALESCE(?, notes)
             WHERE id = ? AND prescription_id = ?`,
            [
              cleanStr(item.dosage) ?? null,
              cleanStr(item.frequency) ?? null,
              cleanStr(item.duration) ?? null,
              item.quantity_prescribed !== undefined ? Math.max(1, parseInt(item.quantity_prescribed) || 1) : null,
              item.quantity_dispensed !== undefined ? Math.max(0, parseInt(item.quantity_dispensed) || 0) : null,
              cleanStr(item.notes) ?? null,
              parseInt(item.id),
              id,
            ]
          );
        } else if (Number(item.medicine_id) > 0) {
          const qtyPrescribed = Math.max(1, parseInt(item.quantity_prescribed) || 1);
          await run(
            db,
            `INSERT INTO prescription_items (prescription_id, medicine_id, dosage, frequency, duration, quantity_prescribed, quantity_dispensed, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              id,
              parseInt(item.medicine_id),
              cleanStr(item.dosage) ?? null,
              cleanStr(item.frequency) ?? null,
              cleanStr(item.duration) ?? null,
              qtyPrescribed,
              Math.max(0, parseInt(item.quantity_dispensed) || 0),
              cleanStr(item.notes) ?? null,
            ]
          );
        }
      }
    }

    const enriched = await fetchEnrichedPrescription(db, id);
    return json(enriched);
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

    const existing = await first(db, 'SELECT id FROM prescriptions WHERE id = ?', [id]);
    if (!existing) {
      return json({ error: 'Prescription not found' }, 404);
    }

    const linkedSale = await first(db, 'SELECT id FROM sales WHERE prescription_id = ? LIMIT 1', [id]);
    if (linkedSale) {
      return json({ error: `Cannot delete prescription linked to sale #${linkedSale.id}. Mark it cancelled instead.` }, 409);
    }

    await run(db, 'DELETE FROM prescription_items WHERE prescription_id = ?', [id]);
    await run(db, 'DELETE FROM prescriptions WHERE id = ?', [id]);
    return json({ message: 'Prescription deleted' });
  }

  return json({ error: 'Not found' }, 404);
}

