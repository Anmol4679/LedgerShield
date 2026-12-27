import pg from "pg";
import type { Pool, PoolClient } from "pg";

export type DatabaseRole = "bootstrap" | "api" | "indexer";
export const CHANNEL = "ledgershield";
export const roleNames = { api: "ledgershield_api", indexer: "ledgershield_indexer" } as const;

export function projectionSchema(value = process.env.LS_PROJECTION_SCHEMA ?? "ledgershield_projection"): string {
  if (!/^ledgershield_projection(?:_[a-z0-9_]{1,32})?$/.test(value)) {
    throw new Error("Invalid LedgerShield projection schema");
  }
  return value;
}

export function createPool(role: DatabaseRole, schema = projectionSchema()): Pool {
  const user = role === "bootstrap" ? process.env.POSTGRES_USER : roleNames[role];
  const password = role === "bootstrap" ? process.env.POSTGRES_PASSWORD
    : process.env[role === "api" ? "LS_API_PASSWORD" : "LS_INDEXER_PASSWORD"];
  if (!user || !password) throw new Error(`Missing database credentials for ${role}`);
  return new pg.Pool({
    host: "127.0.0.1", port: 5433, database: "ledgershield", user, password,
    application_name: `${role}:${projectionSchema(schema)}`,
    options: `-c search_path=${projectionSchema(schema)},pg_catalog`,
    max: 5, connectionTimeoutMillis: 3_000, statement_timeout: 15_000,
  }).on("error", () => console.error("An idle PostgreSQL connection was lost."));
}

export async function inTransaction<T>(
  pool: Pool, task: (client: PoolClient) => Promise<T>, begin = "BEGIN",
): Promise<T> {
  const client = await pool.connect();
  let failedConnection = false;
  // pg-pool removes its idle error handler while this client is checked out.
  const connectionLost = () => { failedConnection = true; };
  client.on("error", connectionLost);
  try {
    await client.query(begin);
    try {
      const result = await task(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      if (!failedConnection) await client.query("ROLLBACK").catch(connectionLost);
      throw error;
    }
  } finally {
    client.release(failedConnection);
    client.off("error", connectionLost);
  }
}
