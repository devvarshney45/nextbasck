'use strict';

// Must be set before any src/ module loads.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://nextmillion:nextmillion@localhost:5432/nextmillion_test';
process.env.OTP_SECRET = 'test-secret-0123456789abcdef';
process.env.RATE_LIMIT_ENABLED = 'false';
process.env.CAPTCHA_PROVIDER = 'none';
process.env.WHATSAPP_PROVIDER = 'console';
process.env.PUBLIC_BASE_URL = 'https://nextmillion.test';

const request = require('supertest');
const { pool } = require('../src/db/pool');
const { migrate } = require('../src/db/migrate');
const { seedConfig } = require('../src/db/seedConfig');
const { seedDemo } = require('../src/db/seedDemo');
const { seedAdmin } = require('../src/db/seedAdmin');
const config = require('../src/services/configService');
const notifications = require('../src/services/notifications');
const { createApp } = require('../src/app');

async function resetDb({ demo = true } = {}) {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
  await seedConfig();
  await seedAdmin();
  if (demo) await seedDemo();
  config.invalidate();
}

const app = () => request(createApp());

let phoneCounter = 0;
const newPhone = () => `+9198765${String(43000 + phoneCounter++)}`;

/** Latest code sent to a phone via the console WhatsApp provider. */
function lastCode(phone) {
  const msgs = notifications.outboxes.whatsapp.filter((m) => m.to === phone && m.template === 'otp');
  const m = msgs[msgs.length - 1];
  return m ? m.params[0] : null;
}

/** Remove resend/send limits so a test can issue several codes quickly. */
async function relaxOtpLimits(overrides = {}) {
  const cur = await config.get('request_rules');
  await config.publish('request_rules', { ...cur, otp_resend_cooldown_seconds: 0, otp_max_sends_per_window: 20, max_requests_per_phone_per_day: 50, ...overrides }, { actor: 'test' });
}

const validBody = (over = {}) => ({
  project_slug: 'demo-alpha-towers',
  user_type: 'buyer',
  name: 'Test Buyer',
  phone: newPhone(),
  consent: true,
  ...over,
});

module.exports = { resetDb, app, pool, newPhone, lastCode, relaxOtpLimits, validBody, config, notifications, seedAdmin };
