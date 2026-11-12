'use strict';

const { pool, tx } = require('../db/pool');
const { E } = require('../lib/errors');
const { audit } = require('./audit');
const razorpay = require('./razorpay');

/**
 * Filterable payment list (PRD 12 Module 9).
 */
async function listPayments({ status, search, date_from, date_to, page = 1, page_size = 20 }) {
  const where = [];
  const params = [];
  const add = (v) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (status) where.push(`p.status = ${add(status)}`);
  if (search) {
    const s = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
    where.push(`(
      p.receipt_number ILIKE ${add(s)} OR
      p.invoice_number ILIKE ${add(s)} OR
      p.provider_payment_id ILIKE ${add(s)} OR
      p.provider_order_id ILIKE ${add(s)} OR
      rr.reference ILIKE ${add(s)} OR
      u.name ILIKE ${add(s)} OR
      u.phone ILIKE ${add(s)}
    )`);
  }
  if (date_from) where.push(`p.created_at >= ${add(new Date(date_from))}`);
  if (date_to) where.push(`p.created_at <= ${add(new Date(date_to))}`);

  const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);

  const { rows } = await pool.query(
    `SELECT p.*,
            rr.reference AS request_reference, rr.type AS report_type, rr.status AS request_status,
            u.id AS user_id, u.name AS user_name, u.phone AS user_phone, u.email AS user_email,
            count(*) OVER() AS total_count
     FROM payments p
     JOIN report_requests rr ON rr.id = p.request_id
     JOIN users u ON u.id = rr.user_id
     ${whereClause}
     ORDER BY p.created_at DESC
     LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );

  const total = rows.length ? Number(rows[0].total_count) : 0;
  return { items: rows, total, page, page_size };
}

/**
 * Gets payment details and full GST invoice data.
 */
async function getPaymentDetail(id) {
  const { rows } = await pool.query(
    `SELECT p.*,
            rr.reference AS request_reference, rr.type AS report_type, rr.status AS request_status,
            u.id AS user_id, u.name AS user_name, u.phone AS user_phone, u.email AS user_email, u.gstin AS user_gstin
     FROM payments p
     JOIN report_requests rr ON rr.id = p.request_id
     JOIN users u ON u.id = rr.user_id
     WHERE p.id = $1`,
    [id]
  );
  if (!rows[0]) throw E.notFound('Payment record not found.', 'PAYMENT_NOT_FOUND');
  return rows[0];
}

/**
 * Issues a payment refund via Razorpay and updates records (PRD 7.3 & PRD 12).
 */
async function issueRefund({ paymentId, amountPaise = null, reason = 'Customer requested refund', actor = 'founder' }) {
  return tx(async (client) => {
    const pRes = await client.query('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [paymentId]);
    const payment = pRes.rows[0];
    if (!payment) throw E.notFound('Payment record not found.', 'PAYMENT_NOT_FOUND');

    if (payment.status !== 'captured') {
      throw E.badRequest(`Cannot refund payment in "${payment.status}" status. Only captured payments can be refunded.`, 'CANNOT_REFUND');
    }

    const refundAmount = amountPaise || payment.amount_paise;
    if (refundAmount <= 0 || refundAmount > payment.amount_paise) {
      throw E.badRequest('Refund amount must be positive and not exceed total paid.', 'INVALID_REFUND_AMOUNT');
    }

    const gatewayRefund = await razorpay.createRefund({
      payment_id: payment.provider_payment_id || `sim_${payment.id}`,
      amount_paise: refundAmount,
      notes: { reason, actor },
    });

    const upd = await client.query(
      `UPDATE payments SET
         status = 'refunded',
         refund_id = $2,
         refund_amount_paise = $3,
         refunded_at = now(),
         updated_at = now()
       WHERE id = $1 RETURNING *`,
      [payment.id, gatewayRefund.id, refundAmount]
    );

    await audit(
      {
        actor,
        action: 'payment.refunded',
        entity: `payment:${payment.id}`,
        before: { status: payment.status, amount_paise: payment.amount_paise },
        after: { status: 'refunded', refund_id: gatewayRefund.id, refund_amount_paise: refundAmount, reason },
      },
      client
    );

    return upd.rows[0];
  });
}

module.exports = {
  listPayments,
  getPaymentDetail,
  issueRefund,
};
