'use strict';

/**
 * Notifications (spec section 11). Every send attempt is recorded in the notifications table.
 * Sending never throws for confirmation-type messages: a failed WhatsApp falls back to email
 * (if the user gave one) and the request itself is never rolled back because of a messaging problem.
 */

const { pool } = require('../db/pool');
const whatsapp = require('./providers/whatsapp');
const sms = require('./providers/sms');
const email = require('./providers/email');

const TEXT = {
  otp: ({ code, minutes }) => `${code} is your NextMillion Realty verification code. It expires in ${minutes} minutes. Do not share it with anyone.`,
  request_confirmation: ({ reference, turnaround }) =>
    `NextMillion Realty: we have received your Builder Report Card request. Reference: ${reference}. Expected turnaround: ${turnaround}. We will update you here as it progresses.`,
};

const PARAMS = {
  otp: ({ code }) => [code],
  request_confirmation: ({ reference, turnaround }) => [reference, turnaround],
};

async function record({ userId, channel, template, status, error }) {
  await pool
    .query('INSERT INTO notifications (user_id, channel, template, status, error) VALUES ($1,$2,$3,$4,$5)', [userId || null, channel, template, status, error || null])
    .catch(() => {});
}

/** Send one templated message on one channel. Throws on provider failure. */
async function sendOn(channel, { userId, to, template, vars }) {
  const text = TEXT[template](vars);
  try {
    let res;
    if (channel === 'whatsapp') res = await whatsapp.send({ to, template, params: PARAMS[template](vars), text });
    else if (channel === 'sms') res = await sms.send({ to, template, text });
    else if (channel === 'email') res = await email.send({ to, subject: template === 'otp' ? 'Your verification code' : 'We received your report request', text });
    else throw new Error(`Unknown channel ${channel}`);
    await record({ userId, channel, template, status: 'sent' });
    return res;
  } catch (err) {
    await record({ userId, channel, template, status: 'failed', error: String(err.message).slice(0, 300) });
    throw err;
  }
}

/** Request confirmation: WhatsApp first, email fallback. Never throws. */
async function sendRequestConfirmation({ userId, phone, email: emailAddr, reference, turnaround }) {
  const vars = { reference, turnaround };
  let consent = { consent_contact: false, consent_whatsapp: false };
  try {
    const { rows } = await pool.query('SELECT consent_contact, consent_whatsapp FROM users WHERE id=$1', [userId]);
    consent = rows[0] || consent;
  } catch (_) {
    return { sent: false, channel: null };
  }
  if (consent.consent_whatsapp) {
    try {
      await sendOn('whatsapp', { userId, to: phone, template: 'request_confirmation', vars });
      return { sent: true, channel: 'whatsapp' };
    } catch (_) { /* email fallback below, if separately consented */ }
  }
  if (consent.consent_contact && emailAddr) {
    try {
      await sendOn('email', { userId, to: emailAddr, template: 'request_confirmation', vars });
      return { sent: true, channel: 'email' };
    } catch (_) { /* no channel succeeded */ }
  }
  return { sent: false, channel: null };
}

module.exports = { sendOn, sendRequestConfirmation, outboxes: { whatsapp: whatsapp.outbox, sms: sms.outbox, email: email.outbox } };
