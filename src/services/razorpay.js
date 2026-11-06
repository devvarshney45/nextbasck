'use strict';

const crypto = require('node:crypto');
const env = require('../config/env');
const { E } = require('../lib/errors');

let mockOrders = new Map();
let mockRefunds = [];

function safeCompare(a, b) {
  if (!a || !b) return false;
  const ba = Buffer.from(a, typeof a === 'string' && a.length % 2 === 0 && /^[0-9a-f]+$/i.test(a) ? 'hex' : 'utf8');
  const bb = Buffer.from(b, typeof b === 'string' && b.length % 2 === 0 && /^[0-9a-f]+$/i.test(b) ? 'hex' : 'utf8');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * Creates a Razorpay order or uses the deterministic sandbox simulator in test/dev mode.
 */
async function createOrder({ amount_paise, currency = 'INR', receipt, notes = {} }) {
  if (!amount_paise || amount_paise <= 0) {
    throw E.badRequest('Invalid payment amount.', 'INVALID_AMOUNT');
  }

  // Live or sandbox API call if keys configured and not in unit test mode
  if (env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && !env.isTest && !env.RAZORPAY_KEY_ID.includes('placeholder')) {
    const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify({
        amount: amount_paise,
        currency,
        receipt,
        notes,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw E.unavailable(`Razorpay order creation failed: ${err.error?.description || res.statusText}`, 'PAYMENT_GATEWAY_ERROR');
    }
    return res.json();
  }

  // Simulated sandbox order for local development & automated test suites
  const orderId = `order_nm_${crypto.randomBytes(8).toString('hex')}`;
  const order = {
    id: orderId,
    entity: 'order',
    amount: amount_paise,
    amount_paid: 0,
    amount_due: amount_paise,
    currency,
    receipt: receipt || `rcpt_${Date.now()}`,
    status: 'created',
    attempts: 0,
    notes,
    created_at: Math.floor(Date.now() / 1000),
  };
  mockOrders.set(orderId, order);
  return order;
}

/**
 * Verifies the payment signature returned by the client-side checkout modal.
 */
function verifyPaymentSignature({ order_id, payment_id, signature, secret = env.RAZORPAY_KEY_SECRET || 'test_secret' }) {
  if (!order_id || !payment_id || !signature) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${order_id}|${payment_id}`).digest('hex');
  return safeCompare(expected, signature);
}

/**
 * Computes payment signature for testing / client-side mock checkout.
 */
function signPayment({ order_id, payment_id, secret = env.RAZORPAY_KEY_SECRET || 'test_secret' }) {
  return crypto.createHmac('sha256', secret).update(`${order_id}|${payment_id}`).digest('hex');
}

/**
 * Verifies Razorpay webhook HMAC signature.
 */
function verifyWebhookSignature({ rawBody, signature, secret = env.RAZORPAY_WEBHOOK_SECRET || 'test_webhook_secret' }) {
  if (!rawBody || !signature) return false;
  const bodyBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const expected = crypto.createHmac('sha256', secret).update(bodyBuffer).digest('hex');
  return safeCompare(expected, signature);
}

/**
 * Computes webhook signature for testing.
 */
function signWebhook({ body, secret = env.RAZORPAY_WEBHOOK_SECRET || 'test_webhook_secret' }) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
  return crypto.createHmac('sha256', secret).update(buf).digest('hex');
}

/**
 * Issues a refund for a payment.
 */
async function createRefund({ payment_id, amount_paise, notes = {} }) {
  if (env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && !env.isTest && !env.RAZORPAY_KEY_ID.includes('placeholder')) {
    const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
    const res = await fetch(`https://api.razorpay.com/v1/payments/${payment_id}/refund`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify({ amount: amount_paise, notes }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw E.unavailable(`Razorpay refund failed: ${err.error?.description || res.statusText}`, 'REFUND_FAILED');
    }
    return res.json();
  }

  // Simulated refund for test / local dev
  const refundId = `rfnd_nm_${crypto.randomBytes(8).toString('hex')}`;
  const refund = {
    id: refundId,
    entity: 'refund',
    amount: amount_paise,
    currency: 'INR',
    payment_id,
    notes,
    status: 'processed',
    created_at: Math.floor(Date.now() / 1000),
  };
  mockRefunds.push(refund);
  return refund;
}

/**
 * Generates structured GST invoice data for a completed payment.
 */
function buildGstInvoice({ invoiceNumber, payment, request, user, billingDetails = {} }) {
  const amountPaise = Number(payment.amount_paise);
  const totalAmountInr = Math.round(amountPaise) / 100;

  // Real estate intelligence & advisory services: 18% GST rate (SAC 998314)
  // Tax inclusive pricing: Base = Total / 1.18
  const gstRate = 0.18;
  const taxableValueInr = Math.round((totalAmountInr / (1 + gstRate)) * 100) / 100;
  const gstAmountInr = Math.round((totalAmountInr - taxableValueInr) * 100) / 100;

  const buyerState = (billingDetails.state || 'Haryana').trim();
  const isHaryana = /^haryana$/i.test(buyerState);

  let cgstInr = 0;
  let sgstInr = 0;
  let igstInr = 0;

  if (isHaryana) {
    cgstInr = Math.round((gstAmountInr / 2) * 100) / 100;
    sgstInr = Math.round((gstAmountInr - cgstInr) * 100) / 100;
  } else {
    igstInr = gstAmountInr;
  }

  return {
    invoice_number: invoiceNumber,
    date: new Date().toISOString().slice(0, 10),
    supplier: {
      name: 'NextMillion Realty Private Limited',
      address: 'Golf Course Road, Sector 54, Gurgaon, Haryana 122002, India',
      gstin: '06AAACN1234F1Z5',
      state: 'Haryana',
      state_code: '06',
    },
    buyer: {
      name: billingDetails.name || user.name || 'Customer',
      phone: user.phone,
      email: billingDetails.email || user.email || null,
      address: billingDetails.address || null,
      gstin: billingDetails.gstin || user.gstin || null,
      state: buyerState,
    },
    items: [
      {
        description: `NextMillion Builder Report Card (${request.type === 'full' ? 'Full Report' : 'Additional Lite Report'}) - Reference: ${request.reference}`,
        sac_code: '998314',
        taxable_value_inr: taxableValueInr,
        gst_rate_pct: 18,
        cgst_inr: cgstInr,
        sgst_inr: sgstInr,
        igst_inr: igstInr,
        total_inr: totalAmountInr,
      },
    ],
    taxable_amount_inr: taxableValueInr,
    cgst_total_inr: cgstInr,
    sgst_total_inr: sgstInr,
    igst_total_inr: igstInr,
    total_tax_inr: gstAmountInr,
    total_amount_inr: totalAmountInr,
    currency: 'INR',
    payment_reference: {
      provider: 'razorpay',
      provider_order_id: payment.provider_order_id,
      provider_payment_id: payment.provider_payment_id,
      receipt_number: payment.receipt_number,
    },
  };
}

module.exports = {
  createOrder,
  verifyPaymentSignature,
  signPayment,
  verifyWebhookSignature,
  signWebhook,
  createRefund,
  buildGstInvoice,
  getMockOrders: () => mockOrders,
  getMockRefunds: () => mockRefunds,
  clearMocks: () => {
    mockOrders.clear();
    mockRefunds = [];
  },
};

