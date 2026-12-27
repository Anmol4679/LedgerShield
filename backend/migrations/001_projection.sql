CREATE TABLE ledger_blocks (
  channel text NOT NULL,
  block_number bigint NOT NULL CHECK (block_number >= 0),
  block_hash text NOT NULL CHECK (block_hash ~ '^[0-9a-f]{64}$'),
  data_hash text NOT NULL CHECK (data_hash ~ '^[0-9a-f]{64}$'),
  previous_hash text NOT NULL CHECK (previous_hash = '' OR previous_hash ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (channel, block_number)
);
CREATE TABLE indexer_checkpoints (
  channel text PRIMARY KEY,
  next_block bigint NOT NULL CHECK (next_block >= 0),
  last_block_hash text,
  processed_at timestamptz,
  CHECK ((next_block = 0 AND last_block_hash IS NULL AND processed_at IS NULL)
      OR (next_block > 0 AND last_block_hash ~ '^[0-9a-f]{64}$' AND processed_at IS NOT NULL))
);
CREATE TABLE ledger_transactions (
  channel text NOT NULL,
  transaction_id text NOT NULL CHECK (transaction_id ~ '^[0-9a-f]{64}$'),
  block_number bigint NOT NULL,
  tx_position integer NOT NULL CHECK (tx_position >= 0),
  ledger_time timestamptz NOT NULL,
  ledger_timestamp text NOT NULL,
  PRIMARY KEY (channel, transaction_id),
  UNIQUE (channel, block_number, tx_position),
  FOREIGN KEY (channel, block_number) REFERENCES ledger_blocks
);
CREATE TABLE ledger_state_writes (
  channel text NOT NULL,
  transaction_id text NOT NULL,
  action_position integer NOT NULL CHECK (action_position >= 0),
  write_position integer NOT NULL CHECK (write_position >= 0),
  record_type text NOT NULL CHECK (record_type IN ('account', 'payment', 'riskAssessment', 'reviewDecision')),
  record_id text NOT NULL,
  record jsonb NOT NULL,
  PRIMARY KEY (channel, transaction_id, action_position, write_position),
  FOREIGN KEY (channel, transaction_id) REFERENCES ledger_transactions
);
CREATE INDEX ledger_writes_record ON ledger_state_writes (channel, record_id, record_type);
CREATE TABLE ledger_events (
  channel text NOT NULL,
  transaction_id text NOT NULL,
  event_position integer NOT NULL CHECK (event_position >= 0),
  event_name text NOT NULL,
  record_id text NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (channel, transaction_id, event_position),
  FOREIGN KEY (channel, transaction_id) REFERENCES ledger_transactions
);
CREATE INDEX ledger_events_record ON ledger_events (channel, record_id);

CREATE TABLE accounts (
  channel text NOT NULL,
  account_id text GENERATED ALWAYS AS (record->>'accountId') STORED,
  owner_msp text GENERATED ALWAYS AS (record->>'ownerMSP') STORED NOT NULL
    CHECK (owner_msp IN ('Org1MSP', 'Org2MSP')),
  balance_paise bigint GENERATED ALWAYS AS ((record->>'balancePaise')::bigint) STORED NOT NULL,
  reserved_paise bigint GENERATED ALWAYS AS ((record->>'reservedPaise')::bigint) STORED NOT NULL,
  schema_version integer GENERATED ALWAYS AS ((record->>'schemaVersion')::integer) STORED NOT NULL,
  created_at timestamptz NOT NULL,
  creation_tx text GENERATED ALWAYS AS (record->>'creationTransactionId') STORED NOT NULL,
  last_tx text NOT NULL,
  record jsonb NOT NULL,
  PRIMARY KEY (channel, account_id),
  FOREIGN KEY (channel, creation_tx) REFERENCES ledger_transactions,
  FOREIGN KEY (channel, last_tx) REFERENCES ledger_transactions,
  CHECK (reserved_paise >= 0 AND balance_paise >= reserved_paise AND balance_paise <= 1000000000000000)
);
CREATE INDEX accounts_org ON accounts (channel, owner_msp, account_id);
CREATE INDEX accounts_time ON accounts (channel, created_at, account_id);
CREATE TABLE payments (
  channel text NOT NULL,
  payment_id text GENERATED ALWAYS AS (record->>'paymentId') STORED,
  sender_account_id text GENERATED ALWAYS AS (record->>'senderAccountId') STORED NOT NULL,
  receiver_account_id text GENERATED ALWAYS AS (record->>'receiverAccountId') STORED NOT NULL,
  sender_msp text GENERATED ALWAYS AS (record->>'senderMSP') STORED NOT NULL CHECK (sender_msp IN ('Org1MSP','Org2MSP')),
  receiver_msp text GENERATED ALWAYS AS (record->>'receiverMSP') STORED NOT NULL CHECK (receiver_msp IN ('Org1MSP','Org2MSP')),
  status text GENERATED ALWAYS AS (record->>'status') STORED NOT NULL
    CHECK (status IN ('AWAITING_ASSESSMENTS','HOLD','SETTLED','REJECTED')),
  amount_paise bigint GENERATED ALWAYS AS ((record->>'amountPaise')::bigint) STORED NOT NULL
    CHECK (amount_paise > 0 AND amount_paise <= 1000000000000000),
  schema_version integer GENERATED ALWAYS AS ((record->>'schemaVersion')::integer) STORED NOT NULL,
  policy_version text GENERATED ALWAYS AS (record->>'assessmentPolicyVersion') STORED,
  created_at timestamptz NOT NULL,
  creation_tx text GENERATED ALWAYS AS (record->>'creationTransactionId') STORED NOT NULL,
  last_tx text NOT NULL,
  settled_at timestamptz,
  settled_block bigint,
  settled_position integer,
  record jsonb NOT NULL,
  PRIMARY KEY (channel, payment_id),
  FOREIGN KEY (channel, sender_account_id) REFERENCES accounts,
  FOREIGN KEY (channel, receiver_account_id) REFERENCES accounts,
  FOREIGN KEY (channel, creation_tx) REFERENCES ledger_transactions,
  FOREIGN KEY (channel, last_tx) REFERENCES ledger_transactions,
  FOREIGN KEY (channel, settled_block, settled_position) REFERENCES ledger_transactions (channel, block_number, tx_position),
  CHECK ((status = 'SETTLED' AND settled_at IS NOT NULL AND settled_block IS NOT NULL AND settled_position IS NOT NULL)
       OR (status <> 'SETTLED' AND settled_at IS NULL AND settled_block IS NULL AND settled_position IS NULL))
);
CREATE INDEX payments_sender_search ON payments (channel, sender_msp, status, created_at, payment_id);
CREATE INDEX payments_receiver_search ON payments (channel, receiver_msp, status, created_at, payment_id);
CREATE INDEX payments_time ON payments (channel, created_at, payment_id);
CREATE INDEX payments_graph_out ON payments (channel, sender_account_id, settled_block, settled_position) WHERE status='SETTLED';
CREATE INDEX payments_graph_in ON payments (channel, receiver_account_id, settled_block, settled_position) WHERE status='SETTLED';
CREATE INDEX payments_graph_time ON payments (channel, settled_at, settled_block, settled_position) WHERE status='SETTLED';

CREATE TABLE risk_assessments (
  channel text NOT NULL,
  payment_id text GENERATED ALWAYS AS (record->>'paymentId') STORED,
  assessor_msp text GENERATED ALWAYS AS (record->>'assessorMSP') STORED CHECK (assessor_msp IN ('Org1MSP','Org2MSP')),
  score integer GENERATED ALWAYS AS ((record->>'score')::integer) STORED NOT NULL CHECK (score BETWEEN 0 AND 10000),
  payment_digest text GENERATED ALWAYS AS (record->>'paymentDigest') STORED NOT NULL CHECK (payment_digest ~ '^[0-9a-f]{64}$'),
  model_digest text GENERATED ALWAYS AS (record->>'modelDigest') STORED NOT NULL CHECK (model_digest ~ '^[0-9a-f]{64}$'),
  report_hash text GENERATED ALWAYS AS (record->>'reportHash') STORED NOT NULL CHECK (report_hash ~ '^[0-9a-f]{64}$'),
  policy_version text GENERATED ALWAYS AS (record->>'assessmentPolicyVersion') STORED NOT NULL,
  recorded_at timestamptz NOT NULL,
  transaction_id text GENERATED ALWAYS AS (record->>'transactionId') STORED NOT NULL,
  record jsonb NOT NULL,
  PRIMARY KEY (channel, payment_id, assessor_msp),
  FOREIGN KEY (channel, payment_id) REFERENCES payments,
  FOREIGN KEY (channel, transaction_id) REFERENCES ledger_transactions
);
CREATE INDEX assessment_org_time ON risk_assessments (channel, assessor_msp, recorded_at);

CREATE TABLE review_decisions (
  channel text NOT NULL,
  payment_id text GENERATED ALWAYS AS (record->>'paymentId') STORED,
  reviewer_msp text GENERATED ALWAYS AS (record->>'reviewerMSP') STORED CHECK (reviewer_msp IN ('Org1MSP','Org2MSP')),
  decision text GENERATED ALWAYS AS (record->>'decision') STORED NOT NULL CHECK (decision IN ('APPROVE','REJECT')),
  actor_id text GENERATED ALWAYS AS (record->>'actorId') STORED NOT NULL CHECK (actor_id ~ '^[0-9a-f]{64}$'),
  recorded_at timestamptz NOT NULL,
  transaction_id text GENERATED ALWAYS AS (record->>'transactionId') STORED NOT NULL,
  record jsonb NOT NULL,
  PRIMARY KEY (channel, payment_id, reviewer_msp),
  FOREIGN KEY (channel, payment_id) REFERENCES payments,
  FOREIGN KEY (channel, transaction_id) REFERENCES ledger_transactions
);
CREATE INDEX review_org_time ON review_decisions (channel, reviewer_msp, recorded_at);

CREATE TABLE fraud_alerts (
  channel text NOT NULL,
  payment_id text NOT NULL,
  hold_transaction_id text NOT NULL,
  hold_block bigint NOT NULL,
  risk_scores jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('HOLD','SETTLED','REJECTED')),
  resolution_transaction_id text,
  opened_at timestamptz NOT NULL,
  PRIMARY KEY (channel, payment_id),
  FOREIGN KEY (channel, payment_id) REFERENCES payments,
  FOREIGN KEY (channel, hold_transaction_id) REFERENCES ledger_transactions,
  FOREIGN KEY (channel, hold_block) REFERENCES ledger_blocks,
  FOREIGN KEY (channel, resolution_transaction_id) REFERENCES ledger_transactions,
  CHECK ((status = 'HOLD') = (resolution_transaction_id IS NULL))
);
CREATE INDEX alerts_status_time ON fraud_alerts (channel, status, opened_at);
