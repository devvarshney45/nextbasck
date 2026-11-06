'use strict';

const crypto = require('node:crypto');
const { pool, tx } = require('../db/pool');
const env = require('../config/env');
const config = require('./configService');
const lifecycle = require('./lifecycle');
const notifications = require('./notifications');
const { audit } = require('./audit');
const { track } = require('./analytics');
const { E } = require('../lib/errors');
const razorpay = require('./razorpay');

function makeReceiptNumber() {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `RCPT-${ts}-${rand}`;
}

async function nextInvoiceNumber(client) {
  const now = new Date();
  const yyyymm = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const res = await client.query(
    `SELECT count(*)::int AS count FROM payments WHERE invoice_number LIKE $1`,
    [`INV-${yyyymm}-%`]
  );
  const seq = (res.rows[0]?.count || 0) + 1;
  return `INV-${yyyymm}-${String(seq).padStart(4, '0')}`;
}

/**
 * Creates an order to checkout a paid report request.
 */
async function createPaymentOrder({ reference, billing_details = {}, user_id = null }) {
  const prices = await config.get('prices');

  return tx(async (client) => {
    const q = await client.query(
      `SELECT r.id, r.reference, r.type, r.status, r.free_flag, r.user_id,
              u.name AS user_name, u.phone AS user_phone, u.email AS user_email, u.gstin AS user_gstin
       FROM report_requests r
       JOIN users u ON u.id = r.user_id
       WHERE r.reference = $1 FOR UPDATE`,
      [reference]
    );
    const r = q.rows[0];
    if (!r) throw E.notFound('Report request not found.', 'REQUEST_NOT_FOUND');

    if (user_id && r.user_id !== user_id) {
      throw E.forbidden('You do not have permission to pay for this request.', 'FORBIDDEN');
    }

    if (r.free_flag) {
      throw E.badRequest('This report request is free and does not require payment.', 'PAYMENT_NOT_REQUIRED');
    }

    if (r.status === 'in_research' || r.status === 'in_review' || r.status === 'ready' || r.status === 'delivered') {
      const existing = await client.query('SELECT id, status FROM payments WHERE request_id = $1 AND status = $2', [r.id, 'captured']);
      if (existing.rows[0]) {
        throw E.conflict('This report request has already been paid for.', 'ALREADY_PAID');
      }
    }

    if (!['awaiting_payment', 'requested', 'verified'].includes(r.status)) {
      throw E.badRequest(`This request is in "${r.status}" status and cannot accept payment.`, 'INVALID_REQUEST_STATUS');
    }

    const amountPaise = r.type === 'full' ? prices.full_paise : prices.lite_extra_paise;
    const receipt = makeReceiptNumber();

    const order = await razorpay.createOrder({
      amount_paise: amountPaise,
      currency: prices.currency || 'INR',
      receipt,
      notes: {
        request_reference: r.reference,
        report_type: r.type,
      },
    });

    const inserted = await client.query(
      `INSERT INTO payments (request_id, provider, provider_order_id, amount_paise, currency, status, receipt_number, billing_details)
       VALUES ($1, 'razorpay', $2, $3, $4, 'created', $5, $6)
       RETURNING id, provider_order_id, amount_paise, currency, status, receipt_number, created_at`,
      [r.id, order.id, amountPaise, prices.currency || 'INR', receipt, JSON.stringify(billing_details)]
    );

    track('payment_order_created', { reference: r.reference, type: r.type, amount_paise: amountPaise });

    return {
      order_id: order.id,
      amount_paise: amountPaise,
      currency: prices.currency || 'INR',
      key_id: env.RAZORPAY_KEY_ID || 'rzp_test_public_key',
      receipt_number: receipt,
      reference: r.reference,
      report_type: r.type,
    };
  });
}

/**
 * Verifies client-side signature submitted after Razorpay checkout completion.
 */
async function verifyClientPayment({ reference, razorpay_order_id, razorpay_payment_id, razorpay_signature, billing_details = {} }) {
  const isValid = razorpay.verifyPaymentSignature({
    order_id: razorpay_order_id,
    payment_id: razorpay_payment_id,
    signature: razorpay_signature,
  });

  if (!isValid) {
    throw E.badRequest('Payment verification failed. Invalid gateway signature.', 'PAYMENT_SIGNATURE_INVALID');
  }

  return processPaymentCapture({
    orderId: razorpay_order_id,
    paymentId: razorpay_payment_id,
    billingDetails: billing_details,
    reference,
  });
}

/**
 * Processes successful payment capture, generates invoice, and advances request lifecycle.
 */
async function processPaymentCapture({ orderId, paymentId, billingDetails = {}, reference = null }) {
  let capturedPayment;
  let requestRef;
  let userRecord;

  const result = await tx(async (client) => {
    let pQuery;
    if (orderId) {
      pQuery = await client.query(
        `SELECT p.*, r.reference, r.type AS report_type, r.status AS request_status, r.user_id,
                u.name AS user_name, u.phone AS user_phone, u.email AS user_email, u.gstin AS user_gstin
         FROM payments p
         JOIN report_requests r ON r.id = p.request_id
         JOIN users u ON u.id = r.user_id
         WHERE p.provider_order_id = $1 FOR UPDATE`,
        [orderId]
      );
    } else if (reference) {
      pQuery = await client.query(
        `SELECT p.*, r.reference, r.type AS report_type, r.status AS request_status, r.user_id,
                u.name AS user_name, u.phone AS user_phone, u.email AS user_email, u.gstin AS user_gstin
         FROM payments p
         JOIN report_requests r ON r.id = p.request_id
         JOIN users u ON u.id = r.user_id
         WHERE r.reference = $1 ORDER BY p.created_at DESC LIMIT 1 FOR UPDATE`,
        [reference]
      );
    }

    const row = pQuery?.rows[0];
    if (!row) throw E.notFound('Payment record not found.', 'PAYMENT_NOT_FOUND');

    requestRef = row.reference;
    userRecord = { id: row.user_id, name: row.user_name, phone: row.user_phone, email: row.user_email, gstin: row.user_gstin };

    if (row.status === 'captured') {
      return {
        success: true,
        reference: row.reference,
        status: row.request_status,
        already_processed: true,
        receipt_number: row.receipt_number,
        invoice_number: row.invoice_number,
      };
    }

    const invoiceNumber = await nextInvoiceNumber(client);
    const invoiceData = razorpay.buildGstInvoice({
      invoiceNumber,
      payment: { ...row, provider_payment_id: paymentId },
      request: { reference: row.reference, type: row.report_type },
      user: userRecord,
      billingDetails: Object.keys(billingDetails).length ? billingDetails : (row.billing_details || {}),
    });

    const upd = await client.query(
      `UPDATE payments
       SET status = 'captured',
           provider_payment_id = COALESCE($2, provider_payment_id),
           invoice_number = $3,
           invoice_date = CURRENT_DATE,
           invoice_data = $4,
           billing_details = $5,
           updated_at = now()
       WHERE id = $1 RETURNING *`,
      [row.id, paymentId, invoiceNumber, JSON.stringify(invoiceData), JSON.stringify(billingDetails)]
    );
    capturedPayment = upd.rows[0];

    // Transition report request status to in_research
    if (['awaiting_payment', 'verified', 'requested'].includes(row.request_status)) {
      if (row.request_status === 'requested') {
        await client.query('UPDATE users SET phone_verified_at = COALESCE(phone_verified_at, now()) WHERE id = $1', [row.user_id]);
        await lifecycle.transition(client, row.request_id, 'verified', { actor: 'payment', note: 'auto-verified on payment' });
      }
      await lifecycle.transition(client, row.request_id, 'in_research', {
        actor: 'payment',
        note: `Payment captured: ${paymentId || row.provider_order_id} (Receipt: ${row.receipt_number})`,
      });
    }

    await client.query('UPDATE report_requests SET payment_id = $2, updated_at = now() WHERE id = $1', [row.request_id, row.id]);

    await audit(
      {
        actor: 'razorpay',
        action: 'payment.captured',
        entity: `payment:${row.id}`,
        before: { status: row.status },
        after: { status: 'captured', provider_payment_id: paymentId, invoice_number: invoiceNumber },
      },
      client
    );

    return {
      success: true,
      reference: row.reference,
      status: 'in_research',
      receipt_number: row.receipt_number,
      invoice_number: invoiceNumber,
      amount_paise: row.amount_paise,
    };
  });

  track('payment_captured', { reference: requestRef, amount_paise: capturedPayment?.amount_paise });

  // Asynchronously dispatch payment receipt confirmation
  const turnaround = (await config.get('turnaround')).text;
  if (userRecord?.phone) {
    notifications.sendOn('whatsapp', {
      userId: userRecord.id,
      to: userRecord.phone,
      template: 'request_confirmation',
      vars: { reference: requestRef, turnaround },
    }).catch(() => {});
  }

  return result;
}

/**
 * Handles incoming Razorpay webhooks.
 */
async function handleWebhook({ rawBody, signature }) {
  const isValid = razorpay.verifyWebhookSignature({ rawBody, signature });
  if (!isValid) {
    throw E.badRequest('Invalid webhook signature.', 'WEBHOOK_SIGNATURE_INVALID');
  }

  const payload = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody);
  const event = payload.event;

  if (event === 'order.paid' || event === 'payment.captured') {
    const paymentEntity = payload.payload?.payment?.entity;
    const orderId = paymentEntity?.order_id || payload.payload?.order?.entity?.id;
    const paymentId = paymentEntity?.id;
    if (orderId) {
      await processPaymentCapture({ orderId, paymentId });
    }
  } else if (event === 'payment.failed') {
    const paymentEntity = payload.payload?.payment?.entity;
    const orderId = paymentEntity?.order_id;
    const errorDesc = paymentEntity?.error_description || 'Payment failed at gateway';
    if (orderId) {
      await pool.query(
        `UPDATE payments SET status = 'failed', failure_reason = $2, updated_at = now()
         WHERE provider_order_id = $1 AND status <> 'captured'`,
        [orderId, errorDesc]
      );
    }
  } else if (event === 'refund.processed' || event === 'payment.refunded') {
    const refundEntity = payload.payload?.refund?.entity;
    const paymentId = refundEntity?.payment_id || payload.payload?.payment?.entity?.id;
    const refundId = refundEntity?.id;
    const amountPaise = refundEntity?.amount;

    if (paymentId) {
      await pool.query(
        `UPDATE payments
         SET status = 'refunded',
             refund_id = COALESCE($2, refund_id),
             refund_amount_paise = COALESCE($3, amount_paise),
             refunded_at = now(),
             updated_at = now()
         WHERE provider_payment_id = $1`,
        [paymentId, refundId, amountPaise]
      );
    }
  }

  return { received: true };
}

/**
 * Retrieves the invoice for a specific payment.
 */
async function getInvoice(paymentId, userId) {
  const { rows } = await pool.query(
    `SELECT p.*, r.reference
     FROM payments p
     JOIN report_requests r ON r.id = p.request_id
     WHERE p.id = $1 AND (r.user_id = $2 OR $2 IS NULL)`,
    [paymentId, userId]
  );
  const p = rows[0];
  if (!p) throw E.notFound('Invoice not found.', 'INVOICE_NOT_FOUND');
  if (p.status !== 'captured' || !p.invoice_data) {
    throw E.badRequest('Invoice has not been generated for this payment.', 'INVOICE_UNAVAILABLE');
  }
  return p.invoice_data;
}

module.exports = {
  createPaymentOrder,
  verifyClientPayment,
  processPaymentCapture,
  handleWebhook,
  getInvoice,
};

