CREATE TABLE IF NOT EXISTS ledgershield_offchain.browser_demo_runs (
  channel text NOT NULL,
  request_key uuid NOT NULL,
  run_name text NOT NULL,
  scenario text NOT NULL CHECK (scenario IN ('normal','review','rejection')),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  plan jsonb,
  reservation_tx text,
  failed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (channel,request_key),
  UNIQUE (channel,run_name)
);

CREATE TABLE IF NOT EXISTS indexer_heartbeat (
  channel text PRIMARY KEY,
  observed_at timestamptz NOT NULL
);
