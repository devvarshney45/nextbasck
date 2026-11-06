'use strict';

const router = require('express').Router();
const crypto = require('node:crypto');
const { z } = require('zod');
const { pool, tx } = require('../db/pool');
const env = require('../config/env');
const { E } = require('../lib/errors');
const { validate, pagination, pageMeta } = require('../lib/http');
const { normalisePhone, maskPhone } = require('../lib/phone');
const { noStore } = require('../middleware/cache');
const limits = require('../middleware/rateLimit');
const { verifyToken } = require('../middleware/captcha');
const notifications = require('../services/notifications');
const config = require('../services/configService');

const hash = (value) => crypto.createHmac('sha256', env.OTP_SECRET).update(value).digest('hex');
const safeEqual = (a,b) => { const x=Buffer.from(a,'hex'); const y=Buffer.from(b,'hex'); return x.length===y.length && crypto.timingSafeEqual(x,y); };

function maskEmail(email) {
  if (!email || !email.includes('@')) return email;
  const [local, domain] = email.split('@');
  if (local.length <= 2) return `${local[0]}*@${domain}`;
  return `${local[0]}${'*'.repeat(Math.max(1, local.length - 2))}${local[local.length - 1]}@${domain}`;
}

async function requireUser(req, _res, next) {
  try {
    const token = (req.get('authorization') || '').match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) throw E.unauthorized('Sign in to access your account.');
    const { rows } = await pool.query(`SELECT u.id,u.name,u.phone,u.phone_verified_at,u.email,u.user_type,
      u.consent_contact,u.consent_whatsapp,u.communication_preferences,s.id AS session_id
      FROM user_sessions s JOIN users u ON u.id=s.user_id
      WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.deleted_at IS NULL`, [hash(token)]);
    if (!rows[0]) throw E.unauthorized('Your session has expired. Please sign in again.');
    req.user = rows[0]; next();
  } catch (err) { next(err); }
}

// OTP login/signup. Console OTP provider is development/test only.
router.post('/auth/otp/request', limits.verify, noStore, validate({ body: z.object({
  phone: z.string().min(7).max(24), name: z.string().trim().min(2).max(100).optional(),
  user_type: z.enum(['buyer','investor','nri','developer']).optional(),
  consent_contact: z.boolean().default(false), consent_whatsapp: z.boolean().default(false),
  channel: z.enum(['whatsapp','sms']).default('whatsapp'), captcha_token: z.string().optional(),
}) }), async (req,res) => {
  const b=req.valid.body;
  if (env.isProd && b.channel !== 'whatsapp') throw E.badRequest('Only the configured WhatsApp OTP channel is available in production.','OTP_CHANNEL_UNAVAILABLE');
  if (!(await verifyToken(b.captcha_token, req.ip))) throw E.badRequest('Please complete the bot check and try again.','CAPTCHA_FAILED');
  const phone=normalisePhone(b.phone);
  const existing=await pool.query('SELECT id,deleted_at FROM users WHERE phone=$1',[phone]);
  if (existing.rows[0]?.deleted_at) throw E.conflict('This phone number belongs to a deleted account. Contact support if you need help.','ACCOUNT_DELETED');
  if (!existing.rows[0] && !b.name) throw E.badRequest('Name is required when creating a new account.','NAME_REQUIRED');
  const rules = await config.get('request_rules');
  const recent = await pool.query(
    `SELECT count(*)::int AS count, max(created_at) AS last_at FROM account_auth_challenges
     WHERE phone=$1 AND created_at > now() - make_interval(mins => $2)`,
    [phone, rules.otp_window_minutes || 60]
  );
  if (recent.rows[0].count >= (rules.otp_max_sends_per_window || 5)) throw E.tooMany('Too many codes requested. Try again later.', 'OTP_SEND_LIMIT');
  const last = recent.rows[0].last_at;
  if (last && (rules.otp_resend_cooldown_seconds || 0) > 0) {
    const waitMs = rules.otp_resend_cooldown_seconds * 1000 - (Date.now() - new Date(last).getTime());
    if (waitMs > 0) throw E.tooMany(`Please wait ${Math.ceil(waitMs / 1000)} seconds before requesting another code.`, 'OTP_COOLDOWN');
  }
  const code=String(crypto.randomInt(0,1_000_000)).padStart(6,'0');
  await pool.query('UPDATE account_auth_challenges SET consumed_at=now() WHERE phone=$1 AND consumed_at IS NULL',[phone]);
  const challenge=await pool.query(`INSERT INTO account_auth_challenges(phone,code_hash,expires_at,name,user_type,consent_contact,consent_whatsapp)
    VALUES($1,$2,now()+interval '5 minutes',$3,$4,$5,$6) RETURNING id`,[phone,hash(`${phone}:${code}`),b.name||null,b.user_type||null,b.consent_contact,b.consent_whatsapp]);
  try { await notifications.sendOn(b.channel,{to:phone,template:'otp',vars:{code,minutes:5}}); }
  catch (_) { await pool.query('UPDATE account_auth_challenges SET consumed_at=now() WHERE id=$1',[challenge.rows[0].id]); throw E.unavailable('Could not send the verification code.','OTP_SEND_FAILED'); }
  res.status(202).json({ challenge_id:challenge.rows[0].id, phone:maskPhone(phone), channel:b.channel, expires_in_seconds:300, resend_after_seconds:60 });
});

router.post('/auth/otp/verify', limits.verify, noStore, validate({ body:z.object({ challenge_id:z.string().uuid(), phone:z.string().min(7).max(24), code:z.string().regex(/^\d{6}$/) }) }), async(req,res)=>{
  const b=req.valid.body; const phone=normalisePhone(b.phone);
  const {rows}=await pool.query(`SELECT * FROM account_auth_challenges WHERE id=$1 AND phone=$2`,[b.challenge_id,phone]);
  const ch=rows[0];
  if(!ch || ch.consumed_at || new Date(ch.expires_at)<new Date()) throw E.badRequest('This code is invalid or expired.','OTP_NOT_ACTIVE');
  if(ch.attempts>=5) throw E.tooMany('Too many incorrect attempts. Request a new code.','OTP_LOCKED');
  if(!safeEqual(ch.code_hash,hash(`${phone}:${b.code}`))){
    const upd=await pool.query('UPDATE account_auth_challenges SET attempts=attempts+1 WHERE id=$1 RETURNING attempts',[ch.id]);
    if(upd.rows[0].attempts>=5) throw E.tooMany('Too many incorrect attempts. Request a new code.','OTP_LOCKED');
    throw E.badRequest('Incorrect verification code.','OTP_INCORRECT');
  }
  const token=crypto.randomBytes(32).toString('base64url');
  const result=await tx(async(client)=>{
    const consumed=await client.query('UPDATE account_auth_challenges SET consumed_at=now() WHERE id=$1 AND consumed_at IS NULL RETURNING id',[ch.id]);
    if(!consumed.rowCount) throw E.conflict('This code has already been used.','OTP_ALREADY_USED');
    let user=await client.query('SELECT id FROM users WHERE phone=$1 AND deleted_at IS NULL FOR UPDATE',[phone]);
    if(!user.rows[0]) user=await client.query(`INSERT INTO users(name,phone,phone_verified_at,user_type,consent_contact,consent_whatsapp,consent_at)
      VALUES($1,$2,now(),$3,$4,$5,CASE WHEN $4 OR $5 THEN now() ELSE NULL END) RETURNING id`,[ch.name,phone,ch.user_type,ch.consent_contact,ch.consent_whatsapp]);
    else await client.query('UPDATE users SET phone_verified_at=COALESCE(phone_verified_at,now()),updated_at=now() WHERE id=$1',[user.rows[0].id]);
    const session=await client.query(`INSERT INTO user_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '30 days') RETURNING expires_at`,[user.rows[0].id,hash(token)]);
    return {user_id:user.rows[0].id,expires_at:session.rows[0].expires_at};
  });
  res.json({ token, token_type:'Bearer', expires_at:result.expires_at, user_id:result.user_id });
});

// Email magic link login / signup (spec 6.17)
router.post('/auth/magic-link/request', limits.verify, noStore, validate({
  body: z.object({
    email: z.string().trim().toLowerCase().email().max(160),
    name: z.string().trim().min(2).max(100).optional(),
    user_type: z.enum(['buyer', 'investor', 'nri', 'developer']).optional(),
    captcha_token: z.string().optional(),
  })
}), async (req, res) => {
  const b = req.valid.body;
  if (!(await verifyToken(b.captcha_token, req.ip))) throw E.badRequest('Please complete the bot check and try again.', 'CAPTCHA_FAILED');

  const existing = await pool.query('SELECT id, deleted_at FROM users WHERE lower(email)=$1', [b.email]);
  if (existing.rows[0]?.deleted_at) throw E.conflict('This email belongs to a deleted account. Contact support if you need help.', 'ACCOUNT_DELETED');

  const rules = await config.get('request_rules');
  const recent = await pool.query(
    `SELECT count(*)::int AS count, max(created_at) AS last_at FROM account_auth_challenges
     WHERE lower(email)=$1 AND challenge_type='magic_link' AND created_at > now() - interval '1 hour'`,
    [b.email]
  );
  if (recent.rows[0].count >= (rules.otp_max_sends_per_window || 5)) throw E.tooMany('Too many login links requested. Try again later.', 'LINK_SEND_LIMIT');
  const last = recent.rows[0].last_at;
  if (last && (rules.otp_resend_cooldown_seconds || 0) > 0) {
    const waitMs = rules.otp_resend_cooldown_seconds * 1000 - (Date.now() - new Date(last).getTime());
    if (waitMs > 0) throw E.tooMany('Please wait before requesting another link.', 'LINK_COOLDOWN');
  }

  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query("UPDATE account_auth_challenges SET consumed_at=now() WHERE lower(email)=$1 AND challenge_type='magic_link' AND consumed_at IS NULL", [b.email]);

  const challenge = await pool.query(
    `INSERT INTO account_auth_challenges(phone, email, challenge_type, code_hash, expires_at, name, user_type, consent_contact)
     VALUES('email:' || $1, $1, 'magic_link', $2, now() + interval '15 minutes', $3, $4, true) RETURNING id`,
    [b.email, hash(`magic:${b.email}:${token}`), b.name || null, b.user_type || null]
  );

  const verifyUrl = `${env.PUBLIC_BASE_URL}/login/verify?token=${token}&email=${encodeURIComponent(b.email)}`;
  try {
    await notifications.sendOn('email', {
      to: b.email,
      template: 'otp',
      vars: { code: verifyUrl, minutes: 15 },
    });
  } catch (_) {
    await pool.query('UPDATE account_auth_challenges SET consumed_at=now() WHERE id=$1', [challenge.rows[0].id]);
    throw E.unavailable('Could not send the sign-in email. Please try again.', 'EMAIL_SEND_FAILED');
  }

  res.status(202).json({
    email: maskEmail(b.email),
    expires_in_seconds: 900,
    resend_after_seconds: 60,
    message: 'Check your email for the sign-in link.',
  });
});

router.post('/auth/magic-link/verify', limits.verify, noStore, validate({
  body: z.object({
    token: z.string().min(20).max(128),
    email: z.string().trim().toLowerCase().email().max(160),
  })
}), async (req, res) => {
  const b = req.valid.body;
  const { rows } = await pool.query(
    `SELECT * FROM account_auth_challenges
     WHERE lower(email)=$1 AND challenge_type='magic_link' AND consumed_at IS NULL AND expires_at > now()`,
    [b.email]
  );
  const ch = rows[0];
  if (!ch) throw E.badRequest('This sign-in link is invalid or has expired.', 'LINK_INVALID');

  if (!safeEqual(ch.code_hash, hash(`magic:${b.email}:${b.token}`))) {
    throw E.badRequest('Invalid sign-in token.', 'LINK_INVALID');
  }

  const sessionToken = crypto.randomBytes(32).toString('base64url');
  const result = await tx(async (client) => {
    await client.query('UPDATE account_auth_challenges SET consumed_at=now() WHERE id=$1', [ch.id]);
    let user = await client.query('SELECT id, phone FROM users WHERE lower(email)=$1 AND deleted_at IS NULL FOR UPDATE', [b.email]);
    if (!user.rows[0]) {
      const dummyPhone = `email:${crypto.randomBytes(8).toString('hex')}`;
      user = await client.query(
        `INSERT INTO users(name, phone, email, user_type, consent_contact, consent_whatsapp, consent_at)
         VALUES($1, $2, $3, $4, true, false, now()) RETURNING id`,
        [ch.name || 'User', dummyPhone, b.email, ch.user_type || 'buyer']
      );
    }
    const session = await client.query(
      `INSERT INTO user_sessions(user_id, token_hash, expires_at)
       VALUES($1, $2, now() + interval '30 days') RETURNING expires_at`,
      [user.rows[0].id, hash(sessionToken)]
    );
    return { user_id: user.rows[0].id, expires_at: session.rows[0].expires_at };
  });

  res.json({ token: sessionToken, token_type: 'Bearer', expires_at: result.expires_at, user_id: result.user_id });
});

router.use('/account', requireUser);
router.get('/account/me', noStore, (req,res)=>res.json({ user:{ id:req.user.id,name:req.user.name,phone:maskPhone(req.user.phone),phone_verified:Boolean(req.user.phone_verified_at),email:req.user.email,user_type:req.user.user_type,consent_contact:req.user.consent_contact,consent_whatsapp:req.user.consent_whatsapp,communication_preferences:req.user.communication_preferences } }));
router.patch('/account/me', noStore, validate({body:z.object({name:z.string().trim().min(2).max(100).optional(),email:z.string().trim().email().max(160).nullable().optional(),user_type:z.enum(['buyer','investor','nri','developer']).optional(),communication_preferences:z.record(z.string(),z.boolean()).optional(),consent_contact:z.boolean().optional(),consent_whatsapp:z.boolean().optional()}).refine(v=>Object.keys(v).length>0)}),async(req,res)=>{
  const b=req.valid.body; const {rows}=await pool.query(`UPDATE users SET name=COALESCE($2,name),email=CASE WHEN $3::boolean THEN $4 ELSE email END,user_type=COALESCE($5,user_type),communication_preferences=COALESCE($6,communication_preferences),consent_contact=COALESCE($7,consent_contact),consent_whatsapp=COALESCE($8,consent_whatsapp),consent_at=CASE WHEN $7 IS NOT NULL OR $8 IS NOT NULL THEN now() ELSE consent_at END,updated_at=now() WHERE id=$1 RETURNING id,name,email,user_type,communication_preferences,consent_contact,consent_whatsapp`,[req.user.id,b.name||null,Object.hasOwn(b,'email'),b.email??null,b.user_type||null,b.communication_preferences?JSON.stringify(b.communication_preferences):null,b.consent_contact??null,b.consent_whatsapp??null]);
  res.json({user:rows[0]});
});
router.get('/account/reports', noStore, validate({query:z.object({...pagination(10,50)})}),async(req,res)=>{
  const f=req.valid.query; const [data,count]=await Promise.all([
    pool.query(`SELECT rr.reference,rr.type,rr.status,rr.free_flag,rr.created_at,rr.updated_at,p.slug AS project_slug,COALESCE(p.name,rr.project_name_text) AS project_name,
      (SELECT json_build_object('id',r.id,'version',r.version,'summary',r.summary,'published_at',r.published_at) FROM reports r WHERE r.request_id=rr.id AND r.published_at IS NOT NULL ORDER BY r.version DESC LIMIT 1) AS report
      FROM report_requests rr LEFT JOIN projects p ON p.id=rr.project_id WHERE rr.user_id=$1 ORDER BY rr.created_at DESC LIMIT $2 OFFSET $3`,[req.user.id,f.page_size,(f.page-1)*f.page_size]),
    pool.query('SELECT count(*)::int AS total FROM report_requests WHERE user_id=$1',[req.user.id])]);
  res.json({items:data.rows,meta:pageMeta(f.page,f.page_size,count.rows[0].total)});
});
router.get('/account/reports/:reference', noStore, validate({params:z.object({reference:z.string().regex(/^[A-Z0-9-]{6,40}$/i)})}), async(req,res)=>{
  const {rows}=await pool.query(`SELECT rr.id,rr.reference,rr.type,rr.status,rr.free_flag,rr.created_at,rr.updated_at,
      COALESCE(p.name,rr.project_name_text) AS project_name,
      (SELECT json_agg(json_build_object('from',l.from_status,'to',l.to_status,'at',l.at) ORDER BY l.at ASC) FROM report_status_log l WHERE l.request_id=rr.id) AS timeline,
      (SELECT json_build_object('id',r.id,'version',r.version,'summary',r.summary,'published_at',r.published_at) FROM reports r WHERE r.request_id=rr.id AND r.published_at IS NOT NULL ORDER BY r.version DESC LIMIT 1) AS report
    FROM report_requests rr LEFT JOIN projects p ON p.id=rr.project_id WHERE rr.reference=$1 AND rr.user_id=$2`,[req.valid.params.reference,req.user.id]);
  if(!rows[0]) throw E.notFound('Report request not found.','REQUEST_NOT_FOUND');
  res.json(rows[0]);
});

router.get('/account/reports/:reference/download', noStore, validate({
  params: z.object({ reference: z.string().regex(/^[A-Z0-9-]{6,40}$/i) }),
  query: z.object({ stream: z.enum(['true', 'false']).optional() })
}), async (req, res) => {
  const { rows: reqRows } = await pool.query(
    `SELECT rr.id, rr.reference, rr.status, r.id AS report_id, r.published_at
     FROM report_requests rr
     LEFT JOIN reports r ON r.request_id = rr.id AND r.published_at IS NOT NULL
     WHERE rr.reference=$1 AND rr.user_id=$2
     ORDER BY r.version DESC LIMIT 1`,
    [req.valid.params.reference, req.user.id]
  );
  const r = reqRows[0];
  if (!r) throw E.notFound('Report request not found.', 'REQUEST_NOT_FOUND');
  if (!r.report_id) {
    throw E.conflict('Your report is still being prepared and will be available once ready.', 'REPORT_NOT_READY');
  }

  const reportsSvc = require('../services/reports');
  if (req.valid.query.stream === 'true') {
    const file = await reportsSvc.getReportDownload(r.report_id);
    res.set({
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${file.filename}"`,
      'Content-Length': file.size,
    });
    return res.send(file.buffer);
  }

  const token = reportsSvc.createDownloadToken(r.report_id, 900);
  const downloadUrl = `${env.PUBLIC_BASE_URL}/api/reports/${r.report_id}/download?token=${token}`;
  res.json({
    report_id: r.report_id,
    download_url: downloadUrl,
    expires_in_seconds: 900,
    expires_at: new Date(Date.now() + 900000).toISOString(),
  });
});

router.get('/account/payments', noStore, async(req,res)=>{
  const {rows}=await pool.query(`SELECT pay.id,pay.provider_order_id,pay.provider_payment_id,pay.amount_paise,pay.currency,pay.status,pay.receipt_number,pay.invoice_number,pay.invoice_date,pay.billing_details,pay.refund_id,pay.refunded_at,pay.created_at,rr.reference
    FROM payments pay JOIN report_requests rr ON rr.id=pay.request_id WHERE rr.user_id=$1 ORDER BY pay.created_at DESC`,[req.user.id]);
  res.json({items:rows});
});

router.get('/account/payments/:id/invoice', noStore, validate({ params: z.object({ id: z.string().uuid() }) }), async (req, res) => {
  const paymentsSvc = require('../services/payments');
  const invoice = await paymentsSvc.getInvoice(req.valid.params.id, req.user.id);
  res.json({ invoice });
});
router.get('/account/comparisons', noStore, async(req,res)=>{
  const {rows}=await pool.query('SELECT id,project_slugs,label,created_at FROM saved_comparisons WHERE user_id=$1 ORDER BY created_at DESC',[req.user.id]); res.json({items:rows});
});
router.post('/account/comparisons', noStore, validate({body:z.object({project_slugs:z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,119}$/)).min(2).max(4),label:z.string().trim().max(100).optional()})}),async(req,res)=>{
  const b=req.valid.body; const unique=[...new Set(b.project_slugs)]; if(unique.length!==b.project_slugs.length) throw E.badRequest('Duplicate projects are not allowed.','DUPLICATE_PROJECTS');
  const found=await pool.query('SELECT slug FROM projects WHERE published AND slug=ANY($1)',[unique]); if(found.rows.length!==unique.length) throw E.badRequest('One or more projects are unavailable.','PROJECT_NOT_FOUND');
  const {rows}=await pool.query('INSERT INTO saved_comparisons(user_id,project_slugs,label) VALUES($1,$2,$3) RETURNING id,project_slugs,label,created_at',[req.user.id,unique,b.label||null]); res.status(201).json(rows[0]);
});
router.delete('/account/comparisons/:id', noStore, validate({params:z.object({id:z.string().uuid()})}),async(req,res)=>{const r=await pool.query('DELETE FROM saved_comparisons WHERE id=$1 AND user_id=$2',[req.valid.params.id,req.user.id]); if(!r.rowCount) throw E.notFound('Saved comparison not found.'); res.status(204).end();});
router.post('/account/logout', noStore, async(req,res)=>{await pool.query('UPDATE user_sessions SET revoked_at=now() WHERE id=$1',[req.user.session_id]);res.status(204).end();});
router.delete('/account', noStore, validate({body:z.object({confirm:z.literal('DELETE')})}),async(req,res)=>{
  await tx(async(client)=>{await client.query('UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1',[req.user.id]); await client.query('DELETE FROM account_auth_challenges WHERE phone=$1',[req.user.phone]); await client.query(`UPDATE users SET name='Deleted user',phone='deleted:'||id::text,email=NULL,deleted_at=now(),consent_contact=false,consent_whatsapp=false,communication_preferences='{}'::jsonb,updated_at=now() WHERE id=$1`,[req.user.id]);});
  res.status(204).end();
});

module.exports=router;
