import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createPool, inTransaction, projectionSchema, roleNames } from "./database.js";

const schema = projectionSchema();
const pool = createPool("bootstrap", schema);

try {
  await inTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(314159, 535897)");
    await db.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    await db.query(`SET LOCAL search_path TO ${schema}, pg_catalog`);
    await db.query("CREATE TABLE IF NOT EXISTS projection_migrations (name text PRIMARY KEY, sha256 text NOT NULL)");
    const directory = new URL("../migrations/", import.meta.url);
    const migrations = (await readdir(directory)).filter((name) => /^\d{3}_[a-z_]+\.sql$/.test(name)).sort();
    for (const name of migrations) {
      const sql = await readFile(new URL(name, directory), "utf8");
      const digest = createHash("sha256").update(sql).digest("hex");
      const previous = await db.query<{ sha256: string }>("SELECT sha256 FROM projection_migrations WHERE name=$1", [name]);
      if (previous.rows[0]) {
        if (previous.rows[0].sha256 !== digest) throw new Error(`Applied migration changed: ${name}`);
        continue;
      }
      await db.query(sql);
      await db.query("INSERT INTO projection_migrations VALUES ($1, $2)", [name, digest]);
    }

    for (const [role, name] of Object.entries(roleNames)) {
      const password = process.env[role === "api" ? "LS_API_PASSWORD" : "LS_INDEXER_PASSWORD"];
      if (!password || !/^[a-f0-9]{64}$/.test(password)) throw new Error("Generate Phase 3 credentials first");
      const known = await db.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [name]);
      if (!known.rowCount) {
        // PostgreSQL role DDL has no bind parameters. format quotes the password on the database side.
        const ddl = await db.query<{ command: string }>(
          "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', $1::text, $2::text) AS command",
          [name, password],
        );
        await db.query(ddl.rows[0].command);
      }
    }
    await db.query(`
      GRANT USAGE ON SCHEMA ${schema} TO ledgershield_indexer, ledgershield_api;
      GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO ledgershield_indexer, ledgershield_api;
      GRANT INSERT ON ledger_blocks, ledger_transactions, ledger_events, ledger_state_writes,
        indexer_checkpoints, accounts, payments, risk_assessments, review_decisions, fraud_alerts TO ledgershield_indexer;
      GRANT UPDATE ON accounts, payments, indexer_checkpoints, fraud_alerts TO ledgershield_indexer;
      GRANT INSERT, UPDATE ON indexer_heartbeat TO ledgershield_indexer;
      GRANT USAGE ON SCHEMA ledgershield_offchain TO ledgershield_api;
      GRANT SELECT, INSERT, UPDATE ON ledgershield_offchain.browser_demo_runs TO ledgershield_api;
      GRANT SELECT, INSERT ON ledgershield_offchain.assessment_reports TO ledgershield_api;
      GRANT SELECT, INSERT, UPDATE ON ledgershield_offchain.api_submissions TO ledgershield_api;
      GRANT SELECT, INSERT ON ledgershield_offchain.assessment_enrollments, ledgershield_offchain.ml_prepared_reports TO ledgershield_api;
      GRANT SELECT, INSERT, UPDATE ON ledgershield_offchain.ml_jobs, ledgershield_offchain.ml_worker_status TO ledgershield_api;
    `);
  });
  console.log(`LedgerShield migrations verified for ${schema}.`);
} catch (error) {
  const code = typeof error === "object" && error && "code" in error ? error.code : "configuration";
  console.error(`Database migration failed (${code}).`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
