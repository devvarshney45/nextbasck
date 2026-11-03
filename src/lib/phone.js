'use strict';

const { parsePhoneNumberFromString } = require('libphonenumber-js/max');
const { E } = require('./errors');

/**
 * The form asks for a WhatsApp number WITH country code. Accepts "+91 98765 43210", "+91-98765-43210".
 * Returns E.164 ("+919876543210") or throws a clear validation error.
 */
function normalisePhone(input) {
  const raw = String(input || '').trim();
  if (!raw.startsWith('+')) {
    throw E.badRequest('Enter your WhatsApp number with the country code, for example +91 98765 43210.', 'PHONE_NEEDS_COUNTRY_CODE');
  }
  const parsed = parsePhoneNumberFromString(raw);
  if (!parsed || !parsed.isValid()) {
    throw E.badRequest('This phone number does not look valid. Please check the digits and country code.', 'PHONE_INVALID');
  }
  // The number receives WhatsApp / SMS codes, so it must be able to be a mobile line.
  const type = parsed.getType();
  if (type && !['MOBILE', 'FIXED_LINE_OR_MOBILE'].includes(type)) {
    throw E.badRequest('Please enter a mobile number that can receive WhatsApp messages.', 'PHONE_NOT_MOBILE');
  }
  return parsed.number; // E.164
}

const maskPhone = (e164) => `${e164.slice(0, 3)}${'•'.repeat(Math.max(0, e164.length - 6))}${e164.slice(-3)}`;

module.exports = { normalisePhone, maskPhone };
