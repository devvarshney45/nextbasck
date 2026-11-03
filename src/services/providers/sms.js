'use strict';

const env = require('../../config/env');

const outbox = [];

/**
 * SMS one-time codes. No SMS vendor has been chosen yet, so only the console provider exists.
 * To go live, add the vendor call here (it must send message.text to message.to) and extend SMS_PROVIDER in env.js.
 */
async function send(message) {
  if (env.SMS_PROVIDER === 'console') {
    outbox.push({ channel: 'sms', ...message });
    if (!env.isTest) console.log(`[sms:console] to=${message.to} :: ${message.text}`);
    return { ok: true, id: `console-${outbox.length}` };
  }
  throw new Error('SMS provider not configured');
}

module.exports = { send, outbox };
