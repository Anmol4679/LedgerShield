CREATE TABLE IF NOT EXISTS ledgershield_offchain.assessment_enrollments (
  channel text NOT NULL,
  reservation_tx text NOT NULL REFERENCES ledgershield_offchain.api_submissions(transaction_id),
  payment_id text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('ml','bootstrap')),
  PRIMARY KEY (channel,reservation_tx)
);
CREATE INDEX IF NOT EXISTS assessment_enrollments_mode
  ON ledgershield_offchain.assessment_enrollments (channel,mode,payment_id);

CREATE TABLE IF NOT EXISTS ledgershield_offchain.ml_jobs (
  channel text NOT NULL,
  payment_id text NOT NULL,
  msp text NOT NULL CHECK (msp IN ('Org1MSP','Org2MSP')),
  reservation_tx text NOT NULL,
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','PREPARED','SUBMITTED','VERIFIED','CONFLICT','FAILED')),
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  submission_attempt integer NOT NULL DEFAULT 0 CHECK (submission_attempt >= 0),
  next_run timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  assessment_tx text CHECK (assessment_tx ~ '^[0-9a-f]{64}$'),
  error_code text,
  PRIMARY KEY (channel,payment_id,msp),
  FOREIGN KEY (channel,reservation_tx) REFERENCES ledgershield_offchain.assessment_enrollments
);
CREATE INDEX IF NOT EXISTS ml_jobs_ready ON ledgershield_offchain.ml_jobs (channel,next_run)
  WHERE state IN ('PENDING','PREPARED','SUBMITTED');

CREATE TABLE IF NOT EXISTS ledgershield_offchain.ml_prepared_reports (
  channel text NOT NULL,
  payment_id text NOT NULL,
  msp text NOT NULL,
  report jsonb NOT NULL,
  canonical text NOT NULL,
  report_hash text NOT NULL CHECK (report_hash ~ '^[0-9a-f]{64}$'),
  context_digest text NOT NULL CHECK (context_digest ~ '^[0-9a-f]{64}$'),
  observed_indicators jsonb NOT NULL CHECK (jsonb_typeof(observed_indicators)='array'),
  context_ms double precision NOT NULL CHECK (context_ms >= 0),
  inference_ms double precision NOT NULL CHECK (inference_ms >= 0),
  feature_ms double precision NOT NULL CHECK (feature_ms >= 0),
  prediction_ms double precision NOT NULL CHECK (prediction_ms >= 0),
  prepared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (channel,payment_id,msp),
  FOREIGN KEY (channel,payment_id,msp) REFERENCES ledgershield_offchain.ml_jobs
);
CREATE TABLE IF NOT EXISTS ledgershield_offchain.ml_worker_status (
  channel text PRIMARY KEY,
  heartbeat timestamptz NOT NULL,
  last_result text NOT NULL
);

