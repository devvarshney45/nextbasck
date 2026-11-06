'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const razorpay = require('../src/services/razorpay');

before(async () => {
  await h.resetDb();
  await h.relaxOtpLimits();
});
after(() => h.pool.end());

const post = (path, body, token) => {
  const req = h.app().post(path).send(body);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
};

const get = (path, token) => {
  const req = h.app().get(path);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
};

async function createPaidRequest(over = {}) {
  const body = h.validBody({ report_type: 'full', ...over });
  const c = await h.app().post('/api/report-requests').send(body);
  assert.equal(c.status, 201);
  const code = h.lastCode(body.phone);
  const v = await h.app().post(`/api/report-requests/${c.body.reference}/verify`).send({ code });
  assert.equal(v.status, 200);
  assert.equal(v.body.status, 'awaiting_payment');
  assert.equal(v.body.free, false);
  return { reference: c.body.reference, phone: body.phone, amount_paise: v.body.checkout.amount_paise };
}

test('7.3 payments: cannot create order for a free report request', async () => {
  const body = h.validBody({ report_type: 'lite' });
  const c = await h.app().post('/api/report-requests').send(body);
  const code = h.lastCode(body.phone);
  const v = await h.app().post(`/api/report-requests/${c.body.reference}/verify`).send({ code });
  assert.equal(v.body.free, true);

  const res = await post('/api/payments/create-order', { reference: c.body.reference });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'PAYMENT_NOT_REQUIRED');
});

test('7.3 payments: creates Razorpay order for paid request with correct price and currency', async () => {
  const { reference, amount_paise } = await createPaidRequest();
  assert.equal(amount_paise, 199900); // Full report price

  const res = await post('/api/payments/create-order', {
    reference,
    billing_details: {
      name: 'Pooja Singhania',
      state: 'Haryana',
    },
  });

  assert.equal(res.status, 201);
  assert.ok(res.body.order_id);
  assert.equal(res.body.amount_paise, 199900);
  assert.equal(res.body.currency, 'INR');
  assert.ok(res.body.receipt_number.startsWith('RCPT-'));
  assert.equal(res.body.reference, reference);

  const payRow = (await h.pool.query('SELECT * FROM payments WHERE provider_order_id=$1', [res.body.order_id])).rows[0];
  assert.ok(payRow);
  assert.equal(payRow.status, 'created');
  assert.equal(Number(payRow.amount_paise), 199900);
});

test('7.3 payments: client payment verification captures payment, generates GST invoice and advances status to in_research', async () => {
  const { reference, phone } = await createPaidRequest();
  const orderRes = await post('/api/payments/create-order', {
    reference,
    billing_details: {
      name: 'Rajesh Khanna',
      address: 'Plot 42, DLF Phase 1, Gurgaon',
      state: 'Haryana',
    },
  });

  const orderId = orderRes.body.order_id;
  const paymentId = `pay_nm_${Date.now()}`;
  const validSignature = razorpay.signPayment({ order_id: orderId, payment_id: paymentId });

  // Tampered signature test (spec 17.11)
  const badVerify = await post('/api/payments/verify', {
    reference,
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: 'tampered_bad_signature_0123456789abcdef',
  });
  assert.equal(badVerify.status, 400);
  assert.equal(badVerify.body.error.code, 'PAYMENT_SIGNATURE_INVALID');

  // Valid signature verification
  const verifyRes = await post('/api/payments/verify', {
    reference,
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: validSignature,
    billing_details: {
      name: 'Rajesh Khanna',
      address: 'Plot 42, DLF Phase 1, Gurgaon',
      state: 'Haryana',
    },
  });

  assert.equal(verifyRes.status, 200);
  assert.equal(verifyRes.body.success, true);
  assert.equal(verifyRes.body.status, 'in_research');
  assert.ok(verifyRes.body.invoice_number.startsWith('INV-'));

  // Database verification
  const payRow = (await h.pool.query('SELECT * FROM payments WHERE provider_order_id=$1', [orderId])).rows[0];
  assert.equal(payRow.status, 'captured');
  assert.equal(payRow.provider_payment_id, paymentId);
  assert.ok(payRow.invoice_number);
  assert.ok(payRow.invoice_data);

  // Check GST breakdown: Haryana -> CGST 9% + SGST 9%
  const inv = payRow.invoice_data;
  assert.equal(inv.buyer.state, 'Haryana');
  assert.ok(inv.cgst_total_inr > 0);
  assert.ok(inv.sgst_total_inr > 0);
  assert.equal(inv.igst_total_inr, 0);
  assert.equal(inv.total_amount_inr, 1999);
  assert.equal(inv.items[0].sac_code, '998314');

  // Request status verification
  const reqRow = (await h.pool.query('SELECT status, payment_id FROM report_requests WHERE reference=$1', [reference])).rows[0];
  assert.equal(reqRow.status, 'in_research');
  assert.equal(reqRow.payment_id, payRow.id);

  // Status log verification
  const log = (await h.pool.query('SELECT to_status, actor FROM report_status_log WHERE request_id=(SELECT id FROM report_requests WHERE reference=$1) ORDER BY id', [reference])).rows;
  assert.ok(log.some((l) => l.to_status === 'in_research' && l.actor === 'payment'));

  // Idempotence: repeat verify call succeeds cleanly without duplicate invoice
  const repeatVerify = await post('/api/payments/verify', {
    reference,
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: validSignature,
  });
  assert.equal(repeatVerify.status, 200);
  assert.equal(repeatVerify.body.already_processed, true);
});

test('7.3 payments: inter-state GST invoice calculates IGST correctly', async () => {
  const { reference } = await createPaidRequest();
  const orderRes = await post('/api/payments/create-order', { reference });
  const orderId = orderRes.body.order_id;
  const paymentId = `pay_delhi_${Date.now()}`;
  const sig = razorpay.signPayment({ order_id: orderId, payment_id: paymentId });

  const verifyRes = await post('/api/payments/verify', {
    reference,
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: sig,
    billing_details: {
      name: 'Delhi Investor',
      state: 'Delhi', // Inter-state supply
    },
  });
  assert.equal(verifyRes.status, 200);

  const payRow = (await h.pool.query('SELECT invoice_data FROM payments WHERE provider_order_id=$1', [orderId])).rows[0];
  const inv = payRow.invoice_data;
  assert.equal(inv.buyer.state, 'Delhi');
  assert.equal(inv.cgst_total_inr, 0);
  assert.equal(inv.sgst_total_inr, 0);
  assert.ok(inv.igst_total_inr > 0);
  assert.equal(inv.total_amount_inr, 1999);
});

test('7.3 webhook: signature verification, payment.captured, payment.failed and refund.processed', async () => {
  // 1. Missing signature
  const noSig = await h.app().post('/api/payments/webhook').send({ event: 'payment.captured' });
  assert.equal(noSig.status, 400);

  // 2. Tampered signature
  const badSig = await h.app()
    .post('/api/payments/webhook')
    .set('x-razorpay-signature', 'tampered_signature_hex')
    .send({ event: 'payment.captured' });
  assert.equal(badSig.status, 400);
  assert.equal(badSig.body.error.code, 'WEBHOOK_SIGNATURE_INVALID');

  // 3. Valid payment.captured webhook
  const { reference } = await createPaidRequest();
  const orderRes = await post('/api/payments/create-order', { reference });
  const orderId = orderRes.body.order_id;
  const paymentId = `pay_wh_${Date.now()}`;

  const payloadCaptured = {
    entity: 'event',
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: paymentId,
          order_id: orderId,
          amount: 199900,
          currency: 'INR',
          status: 'captured',
        },
      },
    },
  };
  const bodyBuf = Buffer.from(JSON.stringify(payloadCaptured), 'utf8');
  const validWhSig = razorpay.signWebhook({ body: bodyBuf });

  const whRes = await h.app()
    .post('/api/payments/webhook')
    .set('x-razorpay-signature', validWhSig)
    .set('Content-Type', 'application/json')
    .send(payloadCaptured);

  assert.equal(whRes.status, 200);
  assert.equal(whRes.body.received, true);

  const payCaptured = (await h.pool.query('SELECT status, provider_payment_id FROM payments WHERE provider_order_id=$1', [orderId])).rows[0];
  assert.equal(payCaptured.status, 'captured');
  assert.equal(payCaptured.provider_payment_id, paymentId);

  // 4. payment.failed webhook
  const { reference: refFail } = await createPaidRequest();
  const failOrder = await post('/api/payments/create-order', { reference: refFail });
  const payloadFailed = {
    entity: 'event',
    event: 'payment.failed',
    payload: {
      payment: {
        entity: {
          id: `pay_fail_${Date.now()}`,
          order_id: failOrder.body.order_id,
          error_description: 'Card declined by issuing bank',
        },
      },
    },
  };
  const failSig = razorpay.signWebhook({ body: JSON.stringify(payloadFailed) });
  const whFail = await h.app()
    .post('/api/payments/webhook')
    .set('x-razorpay-signature', failSig)
    .send(payloadFailed);
  assert.equal(whFail.status, 200);

  const payFailed = (await h.pool.query('SELECT status, failure_reason FROM payments WHERE provider_order_id=$1', [failOrder.body.order_id])).rows[0];
  assert.equal(payFailed.status, 'failed');
  assert.equal(payFailed.failure_reason, 'Card declined by issuing bank');

  // 5. refund.processed webhook
  const refundId = `rfnd_${Date.now()}`;
  const payloadRefund = {
    entity: 'event',
    event: 'refund.processed',
    payload: {
      refund: {
        entity: {
          id: refundId,
          payment_id: paymentId,
          amount: 199900,
          status: 'processed',
        },
      },
    },
  };
  const refundSig = razorpay.signWebhook({ body: JSON.stringify(payloadRefund) });
  const whRefund = await h.app()
    .post('/api/payments/webhook')
    .set('x-razorpay-signature', refundSig)
    .send(payloadRefund);
  assert.equal(whRefund.status, 200);

  const payRefunded = (await h.pool.query('SELECT status, refund_id FROM payments WHERE provider_payment_id=$1', [paymentId])).rows[0];
  assert.equal(payRefunded.status, 'refunded');
  assert.equal(payRefunded.refund_id, refundId);
});

test('7.3 account payments history and invoice retrieval', async () => {
  const phone = h.newPhone();
  // Register user & login
  const reg = await post('/api/auth/otp/request', { phone, name: 'Invoice User' });
  const auth = await post('/api/auth/otp/verify', {
    challenge_id: reg.body.challenge_id,
    phone,
    code: h.lastCode(phone),
  });
  const token = auth.body.token;

  // Create full report request for this user
  const c = await post('/api/report-requests', h.validBody({ phone, report_type: 'full' }), token);
  const code = h.lastCode(phone);
  await post(`/api/report-requests/${c.body.reference}/verify`, { code }, token);

  // Pay
  const order = await post('/api/payments/create-order', { reference: c.body.reference }, token);
  const paymentId = `pay_inv_${Date.now()}`;
  const sig = razorpay.signPayment({ order_id: order.body.order_id, payment_id: paymentId });
  await post('/api/payments/verify', {
    reference: c.body.reference,
    razorpay_order_id: order.body.order_id,
    razorpay_payment_id: paymentId,
    razorpay_signature: sig,
  }, token);

  // View payments history
  const history = await get('/api/account/payments', token);
  assert.equal(history.status, 200);
  assert.equal(history.body.items.length, 1);
  const item = history.body.items[0];
  assert.equal(item.status, 'captured');
  assert.ok(item.invoice_number);

  // Retrieve invoice details
  const invRes = await get(`/api/account/payments/${item.id}/invoice`, token);
  assert.equal(invRes.status, 200);
  assert.equal(invRes.body.invoice.invoice_number, item.invoice_number);
  assert.equal(invRes.body.invoice.total_amount_inr, 1999);
});

