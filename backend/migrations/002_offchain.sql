CREATE SCHEMA IF NOT EXISTS ledgershield_offchain;

CREATE TABLE IF NOT EXISTS ledgershield_offchain.assessment_reports (
  channel text NOT NULL,
  payment_id text NOT NULL,
  assessor_msp text NOT NULL CHECK (assessor_msp IN ('Org1MSP','Org2MSP')),
  assessment_tx text NOT NULL CHECK (assessment_tx ~ '^[0-9a-f]{64}$'),
  report_hash text NOT NULL CHECK (report_hash ~ '^[0-9a-f]{64}$'),
  format_version text NOT NULL,
  report jsonb NOT NULL,
  stored_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel, assessment_tx),
  UNIQUE (channel, payment_id, assessor_msp)
);

CREATE TABLE IF NOT EXISTS ledgershield_offchain.api_submissions (
  principal text NOT NULL,
  request_key text NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  transaction_id text NOT NULL UNIQUE CHECK (transaction_id ~ '^[0-9a-f]{64}$'),
  outcome text NOT NULL DEFAULT 'UNKNOWN' CHECK (outcome IN ('UNKNOWN', 'VALID', 'INVALID', 'REJECTED')),
  validation_code integer,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (principal, request_key)
);
