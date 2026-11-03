'use strict';

/**
 * Request a Builder Report Card (spec 6.2, 7.1, 7.2).
 *
 *   POST create  -> user + report request + lead created, one-time code sent         (status: requested)
 *   POST verify  -> code checked, phone verified, eligibility decided                (verified / awaiting_payment)
 *                   free Report Lite is claimed atomically: one per verified phone
 *                   WhatsApp confirmation (email fallback) with reference + turnaround
 *   GET status   -> confirmation page data (no personal data)
 */

const crypto = require('crypto');
const { pool, tx } = require('../db/pool');
const config = require('./configService');
const otp = require('./otp');
const lifecycle = require('./lifecycle');
const notifications = require('./notifications');
const { audit } = require('./audit');
const { track } = require('./analytics');
const { normalisePhone } = require('../lib/phone');
const { E } = require('../lib/errors');

const REF_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const makeReference = () => `NM-${Array.from(crypto.randomBytes(8), (b) => REF_ALPHABET[b % REF_ALPHABET.length]).join('')}`;

async function resolveProject({ project_slug, project_name }) {
  if (project_slug) {
    const { rows } = await pool.query(
      `SELECT p.id, p.slug, p.name FROM projects p JOIN developers d ON d.id=p.developer_id AND d.status='active' WHERE p.slug=$1 AND p.published`,
      [project_slug]
    );
    if (!rows[0]) throw E.badRequest('We could not find that project. Pick one from the list or type its name.', 'PROJECT_NOT_FOUND');
    return { id: rows[0].id, slug: rows[0].slug, name: rows[0].name, text: null };
  }
  return { id: null, slug: null, name: project_name.trim(), text: project_name.trim() };
}

async function create(input) {
  const rules = await config.get('request_rules');
  const phone = normalisePhone(input.phone);
  const project = await resolveProject(input);
  const channel = input.otp_channel || 'whatsapp';
  const type = input.report_type || 'lite';

  const created = await tx(async (client) => {
    // one request creation per phone at a time, so the duplicate and daily-cap checks cannot be raced
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`req:${phone}`]);

    const daily = await client.query(
      `SELECT count(*)::int AS n FROM report_requests r JOIN users u ON u.id=r.user_id WHERE u.phone=$1 AND r.created_at > now() - interval '24 hours'`,
      [phone]
    );
    if (daily.rows[0].n >= rules.max_requests_per_phone_per_day) {
      throw E.tooMany('You have reached the daily limit for report requests on this number. Please try again tomorrow.', 'DAILY_LIMIT');
    }

    const dup = await client.query(
      `SELECT r.reference, r.status FROM report_requests r JOIN users u ON u.id=r.user_id
       WHERE u.phone=$1 AND r.status <> 'closed' AND r.created_at > now() - make_interval(hours => $2)
         AND (($3::uuid IS NOT NULL AND r.project_id = $3::uuid) OR ($4::text IS NOT NULL AND lower(r.project_name_text) = lower($4)))
       LIMIT 1`,
      [phone, rules.duplicate_window_hours, project.id, project.text]
    );
    if (dup.rows[0]) {
      throw E.conflict('You have already requested a report for this project. Use your reference to check its progress.', 'DUPLICATE_REQUEST', {
        reference: dup.rows[0].reference,
        status: dup.rows[0].status,
      });
    }

    // Never overwrite name/email of a number that is already verified (someone else could be typing it).
    const u = await client.query(
      `INSERT INTO users (name, phone, email, user_type, consent_contact, consent_whatsapp, consent_at)
       VALUES ($1,$2,$3,$4,true,true,now())
       ON CONFLICT (phone) DO UPDATE SET
         name  = CASE WHEN users.phone_verified_at IS NULL THEN EXCLUDED.name  ELSE users.name  END,
         email = CASE WHEN users.phone_verified_at IS NULL THEN EXCLUDED.email ELSE COALESCE(users.email, EXCLUDED.email) END,
         user_type = EXCLUDED.user_type,
         updated_at = now()
       RETURNING id, name, email`,
      [input.name.trim(), phone, input.email || null, input.user_type]
    );
    const user = u.rows[0];

    let request;
    for (let i = 0; i < 5 && !request; i += 1) {
      try {
        await client.query('SAVEPOINT ref');
        request = (
          await client.query(
            `INSERT INTO report_requests (reference, user_id, project_id, project_name_text, type, status)
             VALUES ($1,$2,$3,$4,$5,'requested') RETURNING id, reference, status, type, created_at`,
            [makeReference(), user.id, project.id, project.text, type]
          )
        ).rows[0];
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT ref');
        if (err.code !== '23505') throw err; // reference collision: try another
      }
    }
    if (!request) throw E.unavailable('Could not create your request. Please try again.', 'REFERENCE_FAILED');

    await client.query('INSERT INTO report_status_log (request_id, from_status, to_status, actor) VALUES ($1,NULL,$2,$3)', [request.id, 'requested', 'user']);
    await client.query('INSERT INTO leads (request_id, user_id, user_type) VALUES ($1,$2,$3)', [request.id, user.id, input.user_type]);
    return { request, user };
  });

  track('report_request_submitted', { type, has_project: Boolean(project.id), user_type: input.user_type });

  let otpInfo;
  try {
    otpInfo = await otp.issue({ phone, requestId: created.request.id, userId: created.user.id, channel });
  } catch (err) {
    // The request exists. Let the client retry the code with the reference instead of losing it.
    if (err.details === undefined) err.details = {};
    err.details = { ...err.details, reference: created.request.reference };
    throw err;
  }

  return {
    reference: created.request.reference,
    status: 'requested',
    next_step: 'verify_phone',
    project: { name: project.name, slug: project.slug },
    otp: otpInfo,
  };
}

async function load(reference) {
  const { rows } = await pool.query(
    `SELECT r.id, r.reference, r.status, r.type, r.free_flag, r.created_at, r.project_name_text,
            u.id AS user_id, u.phone, u.email, u.phone_verified_at, p.slug AS project_slug, p.name AS project_name
     FROM report_requests r JOIN users u ON u.id=r.user_id LEFT JOIN projects p ON p.id=r.project_id
     WHERE r.reference=$1`,
    [reference]
  );
  if (!rows[0]) throw E.notFound('We could not find a request with that reference.', 'REQUEST_NOT_FOUND');
  return rows[0];
}

async function resendCode(reference, channel) {
  const r = await load(reference);
  if (r.status !== 'requested') throw E.conflict('This request is already verified.', 'ALREADY_VERIFIED');
  return otp.issue({ phone: r.phone, requestId: r.id, userId: r.user_id, channel: channel || 'whatsapp' });
}

async function paymentInfo(type) {
  const prices = await config.get('prices');
  return { required: true, report_type: type, amount_paise: type === 'full' ? prices.full_paise : prices.lite_extra_paise, currency: prices.currency, gst_note: prices.note || null };
}

async function verify(reference, code) {
  const r = await load(reference);
  const turnaround = (await config.get('turnaround')).text;

  if (r.status !== 'requested') {
    // idempotent: a repeat submit just returns where the request stands
    return outcome(r, turnaround, null, r.status === 'awaiting_payment' ? await paymentInfo(r.type) : null);
  }

  const challengeId = await otp.check({ requestId: r.id, phone: r.phone, code });

  const result = await tx(async (client) => {
    if (!(await otp.consume(client, challengeId))) throw E.conflict('This code was already used.', 'OTP_ALREADY_USED');

    await client.query('UPDATE users SET phone_verified_at = COALESCE(phone_verified_at, now()), updated_at = now() WHERE id=$1', [r.user_id]);
    await lifecycle.transition(client, r.id, 'verified', { actor: 'user', note: 'phone verified by one-time code' });

    // Free report rule (7.2): the primary key on free_report_claims.phone makes "exactly once" a database guarantee.
    let free = false;
    if (r.type === 'lite') {
      const claim = await client.query('INSERT INTO free_report_claims (phone, request_id) VALUES ($1,$2) ON CONFLICT (phone) DO NOTHING RETURNING phone', [r.phone, r.id]);
      free = claim.rowCount === 1;
    }
    await client.query('UPDATE report_requests SET free_flag=$2 WHERE id=$1', [r.id, free]);

    let checkout = null;
    let status = 'verified';
    if (!free) {
      await lifecycle.transition(client, r.id, 'awaiting_payment', { actor: 'system', note: r.type === 'full' ? 'full report is paid' : 'free report already used for this number' });
      status = 'awaiting_payment';
      checkout = await paymentInfo(r.type);
    }
    return { status, free, checkout };
  });

  track('verification_completed', { free: result.free, type: r.type });

  const confirmation = await notifications.sendRequestConfirmation({ userId: r.user_id, phone: r.phone, email: r.email, reference: r.reference, turnaround });
  return outcome({ ...r, status: result.status, free_flag: result.free }, turnaround, confirmation, result.checkout);
}

function outcome(r, turnaround, confirmation, checkout) {
  const free = Boolean(r.free_flag);
  return {
    reference: r.reference,
    status: r.status,
    status_label: lifecycle.LABELS[r.status],
    report_type: r.type,
    free,
    checkout, // null for the free report; price and amount for paid ones (payments land in phase 2)
    confirmation, // null on a repeat call
    expected_turnaround: turnaround,
    message: free
      ? 'Your phone is verified and your free Report Lite is confirmed.'
      : 'Your phone is verified. This report is paid; please continue to checkout.',
  };
}

/** Public status for the confirmation page. Contains no personal data. */
async function getStatus(reference) {
  const r = await load(reference);
  const turnaround = (await config.get('turnaround')).text;
  const next = { requested: 'verify_phone', verified: 'wait_for_updates', awaiting_payment: 'checkout' }[r.status] || 'wait_for_updates';
  return {
    reference: r.reference,
    status: r.status,
    status_label: lifecycle.LABELS[r.status],
    report_type: r.type,
    free: r.free_flag,
    project: { name: r.project_name || r.project_name_text, slug: r.project_slug },
    requested_at: r.created_at,
    expected_turnaround: turnaround,
    next_step: next,
  };
}

/**
 * Admin exception (spec 7.2): grant a free Report Lite to a request that would otherwise be paid.
 * A reason is mandatory and the action is written to the audit log.
 */
async function grantFreeException({ reference, reason, actor }) {
  if (!reason || reason.trim().length < 5) throw E.badRequest('A reason is required to grant a free-report exception.', 'REASON_REQUIRED');
  if (!actor) throw E.badRequest('actor is required', 'ACTOR_REQUIRED');
  return tx(async (client) => {
    const r = (await client.query('SELECT id, type, status, free_flag FROM report_requests WHERE reference=$1 FOR UPDATE', [reference])).rows[0];
    if (!r) throw E.notFound('Request not found.', 'REQUEST_NOT_FOUND');
    if (r.type !== 'lite') throw E.badRequest('Exceptions apply to Report Lite only.', 'EXCEPTION_LITE_ONLY');
    if (r.status !== 'awaiting_payment') throw E.conflict('Only requests awaiting payment can be given an exception.', 'NOT_AWAITING_PAYMENT');
    await lifecycle.transition(client, r.id, 'verified', { actor, note: `free-report exception: ${reason}` });
    await client.query('UPDATE report_requests SET free_flag=true WHERE id=$1', [r.id]);
    await audit({ actor, action: 'report_request.free_exception', entity: `report_request:${reference}`, before: { free_flag: r.free_flag, status: r.status }, after: { free_flag: true, status: 'verified', reason } }, client);
    return { reference, status: 'verified', free: true };
  });
}

module.exports = { create, verify, resendCode, getStatus, grantFreeException };
