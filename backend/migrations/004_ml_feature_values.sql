ALTER TABLE ledgershield_offchain.ml_prepared_reports
  ADD COLUMN IF NOT EXISTS feature_values jsonb
    CHECK (feature_values IS NULL OR jsonb_typeof(feature_values) = 'object');
