import { first, all, run, json, authenticate } from '../utils/d1.js';

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export async function posRoutes(request, env, path, db) {
  const authUser = await authenticate(request, env);
  if (!authUser) {
    return json({ error: 'Unauthorized' }, 401);
  }

  const parts = path.split('/').filter(Boolean);
  const method = request.method;
  const segment = parts[0] || '';
  const url = new URL(request.url);
  const searchParams = url.searchParams;

  if (method === 'POST' && segment === 'sale') {
    return json({error:'Legacy checkout disabled. Use the secure cash sale API. No payment was recorded.'},503);
  }

  if (method === 'POST' && segment === 'shift' && parts[1] === 'open') {
    const body = await request.json().catch(() => ({}));
    const openShift = await first(
      db,
      `SELECT * FROM cashier_shifts WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1`,
      [authUser.id]
    );
    if (openShift) return json({ error: 'An open shift already exists', shift: openShift }, 409);

    const openingFloat = Number(body.opening_float);
    if (!Number.isFinite(openingFloat) || openingFloat < 0) {
      return json({ error: 'Opening float must be a non-negative number' }, 400);
    }

    const now = new Date().toISOString();
    const info = await run(
      db,
      `INSERT INTO cashier_shifts (user_id, branch_id, opening_float, status, opened_at)
       VALUES (?, ?, ?, 'open', ?)`,
      [authUser.id, body.branch_id || 1, openingFloat, now]
    );
    const shift = await first(db, 'SELECT * FROM cashier_shifts WHERE id = ?', [info.lastInsertRowid]);
    return json(shift, 201);
  }

  if (method === 'POST' && segment === 'shift' && parts[1] === 'close') {
    const body = await request.json().catch(() => ({}));
    const shift = await first(
      db,
      `SELECT * FROM cashier_shifts WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1`,
      [authUser.id]
    );
    if (!shift) return json({ error: 'No open shift found' }, 404);

    const cashSales = await first(
      db,
      `SELECT COALESCE(SUM(total_amount), 0) AS total
       FROM sales
       WHERE status = 'completed' AND id IN (SELECT sale_id FROM pharmacy_cash_intents WHERE sale_id IS NOT NULL) AND user_id = ?
         AND payment_method = 'cash'
         AND created_at >= ?`,
      [authUser.id, shift.opened_at]
    );
    const expectedCash = round2(Number(shift.opening_float) + Number(cashSales?.total || 0));
    const closingCash = Number(body.closing_cash);
    if (!Number.isFinite(closingCash) || closingCash < 0) {
      return json({ error: 'Valid closing_cash is required' }, 400);
    }
    const difference = round2(closingCash - expectedCash);
    const now = new Date().toISOString();
    await run(
      db,
      `UPDATE cashier_shifts
       SET closing_cash = ?, expected_cash = ?, difference = ?, status = 'closed',
           closed_at = ?, notes = ?
       WHERE id = ?`,
      [closingCash, expectedCash, difference, now, body.notes || null, shift.id]
    );
    const closed = await first(db, 'SELECT * FROM cashier_shifts WHERE id = ?', [shift.id]);
    return json(closed);
  }

  if (method === 'GET' && segment === 'shift' && parts[1] === 'current') {
    const shift = await first(
      db,
      `SELECT * FROM cashier_shifts WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1`,
      [authUser.id]
    );
    return json(shift || null);
  }

  if (method === 'GET' && segment === 'till-reconciliation') {
    const date = searchParams.get('date') || new Date().toISOString().split('T')[0];
    const branchId = searchParams.get('branch_id');
    let branchClause = '';
    const params = [date];
    if (branchId) {
      branchClause = ' AND branch_id = ?';
      params.push(parseInt(branchId, 10));
    }
    const methods = await all(
      db,
      `SELECT payment_method, COUNT(*) AS transaction_count,
              COALESCE(SUM(total_amount), 0) AS sales_total,
              COALESCE(SUM(amount_paid), 0) AS amount_received
       FROM sales
       WHERE status = 'completed' AND id IN (SELECT sale_id FROM pharmacy_cash_intents WHERE sale_id IS NOT NULL) AND DATE(created_at) = ?${branchClause}
       GROUP BY payment_method
       ORDER BY payment_method`,
      params
    );
    const totals = await first(
      db,
      `SELECT COALESCE(SUM(total_amount), 0) AS sales_total,
              COALESCE(SUM(discount_amount), 0) AS discounts,
              COALESCE(SUM(vat_amount), 0) AS vat
       FROM sales
       WHERE status = 'completed' AND id IN (SELECT sale_id FROM pharmacy_cash_intents WHERE sale_id IS NOT NULL) AND DATE(created_at) = ?${branchClause}`,
      params
    );
    const shifts = await all(
      db,
      `SELECT cs.*, u.full_name AS cashier_name
       FROM cashier_shifts cs
       LEFT JOIN users u ON u.id = cs.user_id
       WHERE DATE(cs.opened_at) = ?${branchId ? ' AND cs.branch_id = ?' : ''}
       ORDER BY cs.opened_at DESC`,
      branchId ? [date, parseInt(branchId, 10)] : [date]
    );
    return json({ date, methods, totals: totals || {}, shifts });
  }

  if (method === 'GET' && segment === 'sales') {
    const page = Math.max(1, parseInt(searchParams.get('page'), 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit'), 10) || 50));
    const offset = (page - 1) * limit;
    const startDate = searchParams.get('start_date');
    const endDate = searchParams.get('end_date');
    const userId = searchParams.get('user_id');

    let where = "WHERE s.status = 'completed' AND s.id IN (SELECT sale_id FROM pharmacy_cash_intents WHERE sale_id IS NOT NULL)";
    const params = [];

    if (startDate) {
      where += ' AND s.created_at >= ?';
      params.push(startDate);
    }
    if (endDate) {
      where += ' AND s.created_at <= ?';
      params.push(endDate + 'T23:59:59');
    }
    if (userId) {
      where += ' AND s.user_id = ?';
      params.push(parseInt(userId, 10));
    }

    const countRow = await first(db, `SELECT COUNT(*) as total FROM sales s ${where}`, params);
    const total = countRow ? countRow.total : 0;

    const sales = await all(
      db,
      `SELECT s.*, u.full_name as user_name, c.name as customer_name
       FROM sales s
       LEFT JOIN users u ON u.id = s.user_id
       LEFT JOIN customers c ON c.id = s.customer_id
       ${where}
       ORDER BY s.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    return json({ sales, total, page, limit, totalPages: Math.ceil(total / limit) });
  }

  if (method === 'GET' && segment === 'today-summary') {
    const today = new Date().toISOString().split('T')[0];

    const totalSales = await first(
      db,
      `SELECT COUNT(*) as count, COALESCE(SUM(total_amount), 0) as total, COALESCE(SUM(discount_amount), 0) as discounts, COALESCE(SUM(vat_amount), 0) as taxes
       FROM sales WHERE status = 'completed' AND id IN (SELECT sale_id FROM pharmacy_cash_intents WHERE sale_id IS NOT NULL) AND DATE(created_at) = ?`,
      [today]
    );
    const paymentBreakdown = await all(
      db,
      `SELECT payment_method, COUNT(*) as count, SUM(total_amount) as total
       FROM sales WHERE status = 'completed' AND id IN (SELECT sale_id FROM pharmacy_cash_intents WHERE sale_id IS NOT NULL) AND DATE(created_at) = ?
       GROUP BY payment_method`,
      [today]
    );
    const itemsSold = await first(
      db,
      `SELECT COALESCE(SUM(si.quantity), 0) as count
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.status = 'completed' AND s.id IN (SELECT sale_id FROM pharmacy_cash_intents WHERE sale_id IS NOT NULL) AND DATE(s.created_at) = ?`,
      [today]
    );

    return json({
      date: today,
      total_sales: totalSales?.count || 0,
      total_revenue: totalSales?.total || 0,
      total_discounts: totalSales?.discounts || 0,
      total_taxes: totalSales?.taxes || 0,
      items_sold: itemsSold?.count || 0,
      payment_methods: paymentBreakdown,
    });
  }

  if (method === 'GET' && segment === 'profit') {
    if (!['admin', 'manager', 'pharmacist'].includes(authUser.role)) {
      return json({ error: 'Insufficient permissions' }, 403);
    }
    const startDate = searchParams.get('start_date') || new Date().toISOString().split('T')[0];
    const endDate = searchParams.get('end_date') || startDate;

    const revenue = await first(
      db,
      `SELECT COALESCE(SUM(total_amount), 0) as total
       FROM sales WHERE status = 'completed' AND id IN (SELECT sale_id FROM pharmacy_cash_intents WHERE sale_id IS NOT NULL) AND DATE(created_at) BETWEEN ? AND ?`,
      [startDate, endDate]
    );
    const cost = await first(
      db,
      `SELECT COALESCE(SUM(b.purchase_price * si.quantity), 0) as total
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       JOIN batches b ON b.id = si.batch_id
       WHERE s.status = 'completed' AND s.id IN (SELECT sale_id FROM pharmacy_cash_intents WHERE sale_id IS NOT NULL) AND DATE(s.created_at) BETWEEN ? AND ?`,
      [startDate, endDate]
    );

    const revTotal = revenue?.total || 0;
    const costTotal = cost?.total || 0;
    const profit = round2(revTotal - costTotal);

    return json({
      start_date: startDate,
      end_date: endDate,
      revenue: revTotal,
      cost: costTotal,
      profit,
      margin: revTotal > 0 ? ((profit / revTotal) * 100).toFixed(2) : '0.00',
    });
  }

  if (method === 'POST' && segment === 'void') {
    const id = parts[1] ? parseInt(parts[1], 10) : null;
    if (!id) return json({ error: 'Sale ID is required' }, 400);

    const sale = await first(db, 'SELECT * FROM sales WHERE id = ?', [id]);
    if (!sale) return json({ error: 'Sale not found' }, 404);
    if (sale.status === 'voided') return json({ error: 'Sale already voided' }, 400);

    if (!['admin', 'manager', 'pharmacist'].includes(authUser.role) && sale.user_id !== authUser.id) {
      return json({ error: 'Insufficient permissions to void this sale' }, 403);
    }

    await run(db, "UPDATE sales SET status = 'voided' WHERE id = ?", [id]);

    const items = await all(db, 'SELECT * FROM sale_items WHERE sale_id = ?', [id]);
    for (const item of items) {
      if (item.batch_id) {
        await run(db, 'UPDATE batches SET quantity = quantity + ? WHERE id = ?', [item.quantity, item.batch_id]);
        await run(
          db,
          `INSERT INTO inventory_adjustments (medicine_id, batch_id, adjustment_type, quantity, reason, user_id, created_at)
           VALUES (?, ?, 'increase', ?, ?, ?, ?)`,
          [item.medicine_id, item.batch_id, item.quantity, `Sale #${id} voided`, authUser.id, new Date().toISOString()]
        );
      }
    }

    if (sale.customer_id && sale.loyalty_points_earned > 0) {
      await run(
        db,
        'UPDATE customers SET loyalty_points = MAX(0, loyalty_points - ?), total_purchases = MAX(0, total_purchases - ?) WHERE id = ?',
        [sale.loyalty_points_earned, sale.total_amount, sale.customer_id]
      );
    }

    return json({ message: 'Sale voided successfully' });
  }

  if (method === 'GET' && segment && !['sales', 'today-summary', 'profit', 'void', 'shift', 'till-reconciliation'].includes(segment)) {
    const id = parseInt(segment, 10);
    if (isNaN(id)) return json({ error: 'Invalid ID' }, 400);

    const sale = await first(
      db,
      `SELECT s.*, u.full_name as user_name, c.name as customer_name
       FROM sales s
       LEFT JOIN users u ON u.id = s.user_id
       LEFT JOIN customers c ON c.id = s.customer_id
       WHERE s.id = ?`,
      [id]
    );
    if (!sale) return json({ error: 'Sale not found' }, 404);

    const items = await all(
      db,
      `SELECT si.*, m.brand_name, m.brand_name as medicine_name, m.generic_name, m.strength, b.batch_number
       FROM sale_items si
       JOIN medicines m ON m.id = si.medicine_id
       LEFT JOIN batches b ON b.id = si.batch_id
       WHERE si.sale_id = ?`,
      [id]
    );

    return json({ ...sale, items });
  }

  return json({ error: 'Not found' }, 404);
}
