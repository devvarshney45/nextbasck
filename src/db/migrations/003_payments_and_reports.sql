-- Migration 003: Payments enhancements (invoices, refunds, billing), report storage & magic link auth

-- 1. Payments table enhancements for GST invoicing, refunds and failure tracking
ALTER TABLE payments ADD COLUMN IF NOT EXISTS invoice_number text UNIQUE;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS invoice_date date;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS invoice_data jsonb;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS billing_details jsonb;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refund_id text;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refund_amount_paise bigint CHECK (refund_amount_paise >= 0);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_at timestamptz;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS failure_reason text;

CREATE INDEX IF NOT EXISTS payments_invoice_idx ON payments (invoice_number) WHERE invoice_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS payments_status_idx ON payments (status);

-- 2. Report storage metadata and download tracking
ALTER TABLE reports ADD COLUMN IF NOT EXISTS file_size_bytes bigint;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS checksum text;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS download_count integer NOT NULL DEFAULT 0;

-- 3. Magic link support on auth challenges
ALTER TABLE account_auth_challenges ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE account_auth_challenges ADD COLUMN IF NOT EXISTS challenge_type text NOT NULL DEFAULT 'phone_otp' CHECK (challenge_type IN ('phone_otp', 'magic_link'));
CREATE INDEX IF NOT EXISTS account_auth_email_idx ON account_auth_challenges (lower(email), created_at DESC) WHERE email IS NOT NULL;

-- 4. User billing and GST details
ALTER TABLE users ADD COLUMN IF NOT EXISTS gstin text;

