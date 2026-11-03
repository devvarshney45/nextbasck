'use strict';

const env = require('../../config/env');

const outbox = []; // console provider keeps messages here (used by tests, logged in dev)

/**
 * message: { to (E.164), template ('otp' | 'request_confirmation'), params: [...], text }
 * Meta WhatsApp Cloud API needs PRE-APPROVED templates (spec section 11). Template names come from env.
 */
async function send(message) {
  if (env.WHATSAPP_PROVIDER === 'console') {
    outbox.push({ channel: 'whatsapp', ...message });
    if (!env.isTest) console.log(`[whatsapp:console] to=${message.to} template=${message.template} :: ${message.text}`);
    return { ok: true, id: `console-${outbox.length}` };
  }

  const templateName = message.template === 'otp' ? env.WHATSAPP_TEMPLATE_OTP : env.WHATSAPP_TEMPLATE_CONFIRMATION;
  const components = [{ type: 'body', parameters: message.params.map((p) => ({ type: 'text', text: String(p) })) }];
  if (message.template === 'otp') {
    // authentication templates carry the code in a copy-code button too
    components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: String(message.params[0]) }] });
  }
  const res = await fetch(`https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: message.to.replace(/^\+/, ''),
      type: 'template',
      template: { name: templateName, language: { code: env.WHATSAPP_TEMPLATE_LANG }, components },
    }),
    signal: AbortSignal.timeout(8000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`WhatsApp API ${res.status}: ${body.error ? body.error.message : 'unknown error'}`);
  return { ok: true, id: body.messages && body.messages[0] && body.messages[0].id };
}

module.exports = { send, outbox };
