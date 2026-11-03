'use strict';

const nodemailer = require('nodemailer');
const env = require('../../config/env');

const outbox = [];
let transport;

async function send({ to, subject, text }) {
  if (!env.SMTP_URL) {
    outbox.push({ channel: 'email', to, subject, text });
    if (!env.isTest) console.log(`[email:console] to=${to} subject=${subject}`);
    return { ok: true, id: `console-${outbox.length}` };
  }
  transport = transport || nodemailer.createTransport(env.SMTP_URL);
  const info = await transport.sendMail({ from: env.EMAIL_FROM, to, subject, text });
  return { ok: true, id: info.messageId };
}

module.exports = { send, outbox };
