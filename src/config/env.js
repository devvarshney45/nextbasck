'use strict';

require('dotenv').config();
const { z } = require('zod');

const bool = (def) =>
  z
    .enum(['true', 'false'])
    .default(def ? 'true' : 'false')
    .transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DB_POOL_MAX: z.coerce.number().int().min(2).max(50).default(10),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  PUBLIC_BASE_URL: z.string().url().default('http://localhost:3000'),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  TRUST_PROXY: z.string().default('false'),

  OTP_SECRET: z.string().min(16, 'OTP_SECRET must be at least 16 characters'),

  CAPTCHA_PROVIDER: z.enum(['none', 'turnstile']).default('none'),
  CAPTCHA_SECRET: z.string().optional().default(''),

  WHATSAPP_PROVIDER: z.enum(['console', 'meta']).default('console'),
  WHATSAPP_TOKEN: z.string().optional().default(''),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional().default(''),
  WHATSAPP_API_VERSION: z.string().default('v20.0'),
  WHATSAPP_TEMPLATE_OTP: z.string().default('nm_otp'),
  WHATSAPP_TEMPLATE_CONFIRMATION: z.string().default('nm_request_confirmation'),
  WHATSAPP_TEMPLATE_LANG: z.string().default('en'),

  SMS_PROVIDER: z.enum(['console']).default('console'),

  SMTP_URL: z.string().optional().default(''),
  EMAIL_FROM: z.string().default('NextMillion Realty <no-reply@example.com>'),

  RAZORPAY_KEY_ID: z.string().optional().default(''),
  RAZORPAY_KEY_SECRET: z.string().optional().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional().default(''),
  RAZORPAY_ENV: z.enum(['test', 'live']).default('test'),

  REPORTS_STORAGE_PATH: z.string().optional().default(''),
  REPORT_DOWNLOAD_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(900),


  RATE_LIMIT_ENABLED: bool(true),
  CMS_ADMIN_EMAIL: z.string().trim().toLowerCase().email().optional(),
  CMS_ADMIN_PASSWORD_HASH: z.string().regex(/^[0-9a-f]{32}:[0-9a-f]{128}$/).optional(),
  CMS_ADMIN_ORIGIN: z.string().url().optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
  throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
}

const env = parsed.data;
const cmsSettings = [env.CMS_ADMIN_EMAIL, env.CMS_ADMIN_PASSWORD_HASH, env.CMS_ADMIN_ORIGIN];
if (cmsSettings.some(Boolean) && !cmsSettings.every(Boolean)) {
  throw new Error('Configure CMS_ADMIN_EMAIL, CMS_ADMIN_PASSWORD_HASH, and CMS_ADMIN_ORIGIN together.');
}
if (env.CMS_ADMIN_ORIGIN) {
  const url = new URL(env.CMS_ADMIN_ORIGIN);
  if (url.origin !== env.CMS_ADMIN_ORIGIN || !['http:', 'https:'].includes(url.protocol) ||
      (env.NODE_ENV === 'production' && url.protocol !== 'https:')) {
    throw new Error('CMS_ADMIN_ORIGIN must be a bare HTTP(S) origin and use HTTPS in production.');
  }
}
env.isProd = env.NODE_ENV === 'production';
env.isTest = env.NODE_ENV === 'test';
env.corsOrigins = env.CORS_ORIGINS.split(',')
  .map((s) => s.trim())
  .filter(Boolean);
if (env.NODE_ENV === 'development' && process.env.CORS_ORIGINS === undefined) {
  env.corsOrigins.push('http://localhost:5173', 'http://127.0.0.1:5173');
}

// Fail fast: never run production with stub providers or without bot protection.
if (env.isProd) {
  const problems = [];
  if (env.CAPTCHA_PROVIDER === 'none') problems.push('CAPTCHA_PROVIDER must not be "none"');
  if (env.CAPTCHA_PROVIDER === 'turnstile' && !env.CAPTCHA_SECRET)
    problems.push('CAPTCHA_SECRET is required for turnstile');
  if (env.WHATSAPP_PROVIDER === 'console') problems.push('WHATSAPP_PROVIDER must not be "console"');
  if (env.WHATSAPP_PROVIDER === 'meta' && (!env.WHATSAPP_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID))
    problems.push('WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID are required for meta');
  if (!env.RATE_LIMIT_ENABLED) problems.push('RATE_LIMIT_ENABLED must be true');
  if (/change-me|dev-only|replace-with/i.test(env.OTP_SECRET)) problems.push('OTP_SECRET is still a placeholder');
  if (!env.RAZORPAY_KEY_ID || /placeholder|change-me/i.test(env.RAZORPAY_KEY_ID))
    problems.push('RAZORPAY_KEY_ID is required for production');
  if (!env.RAZORPAY_KEY_SECRET || /placeholder|change-me/i.test(env.RAZORPAY_KEY_SECRET))
    problems.push('RAZORPAY_KEY_SECRET is required for production');
  if (!env.RAZORPAY_WEBHOOK_SECRET || /placeholder|change-me/i.test(env.RAZORPAY_WEBHOOK_SECRET))
    problems.push('RAZORPAY_WEBHOOK_SECRET is required for production');
  if (problems.length) {
    throw new Error(`Unsafe production configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
}

module.exports = env;
