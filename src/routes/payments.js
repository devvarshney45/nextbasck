'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate } = require('../lib/http');
const { noStore } = require('../middleware/cache');
const limits = require('../middleware/rateLimit');
const payments = require('../services/payments');
const { E } = require('../lib/errors');

const reference = z.string().regex(/^NM-[A-Z0-9]{8}$/, 'Invalid reference');

const billingSchema = z.object({
  name: z.string().trim().max(100).optional(),
  email: z.string().trim().email().max(160).optional(),
  phone: z.string().trim().max(24).optional(),
  address: z.string().trim().max(300).optional(),
  state: z.string().trim().max(60).optional(),
  gstin: z.string().trim().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/, 'Invalid GSTIN format').optional(),
}).optional();

// Create Razorpay order for checking out a paid report (spec 7.3)
router.post(
  '/payments/create-order',
  limits.submit,
  noStore,
  validate({
    body: z.object({
      reference,
      billing_details: billingSchema,
    }),
  }),
  async (req, res) => {
    const b = req.valid.body;
    const authHeader = req.get('authorization');
    let userId = null;
    if (authHeader) {
      // Optional authentication check
      try {
        const token = authHeader.match(/^Bearer\s+(.+)$/i)?.[1];
        if (token) {
          const crypto = require('node:crypto');
          const env = require('../config/env');
          const hash = crypto.createHmac('sha256', env.OTP_SECRET).update(token).digest('hex');
          const { pool } = require('../db/pool');
          const u = await pool.query(
            `SELECT user_id FROM user_sessions WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>now()`,
            [hash]
          );
          userId = u.rows[0]?.user_id || null;
        }
      } catch (_) {}
    }

    const order = await payments.createPaymentOrder({
      reference: b.reference,
      billing_details: b.billing_details || {},
      user_id: userId,
    });
    res.status(201).json(order);
  }
);

// Verify client-side checkout signature
router.post(
  '/payments/verify',
  limits.submit,
  noStore,
  validate({
    body: z.object({
      reference,
      razorpay_order_id: z.string().min(8).max(64),
      razorpay_payment_id: z.string().min(8).max(64),
      razorpay_signature: z.string().min(32).max(128),
      billing_details: billingSchema,
    }),
  }),
  async (req, res) => {
    const b = req.valid.body;
    const result = await payments.verifyClientPayment(b);
    res.json(result);
  }
);

// Razorpay server-side webhook (spec 7.3)
router.post('/payments/webhook', limits.general, async (req, res) => {
  const signature = req.get('x-razorpay-signature');
  if (!signature) {
    throw E.badRequest('Missing x-razorpay-signature header.', 'MISSING_SIGNATURE');
  }

  const rawBody = req.rawBody || JSON.stringify(req.body);
  const result = await payments.handleWebhook({ rawBody, signature });
  res.json(result);
});

module.exports = router;

