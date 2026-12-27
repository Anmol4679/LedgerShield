import pg from "pg";
import { createApp } from "./app.js";

const { POSTGRES_USER: user, POSTGRES_PASSWORD: password } = process.env;

if (!user || !password) {
  throw new Error("Set POSTGRES_USER and POSTGRES_PASSWORD in the root .env.");
}

const pool = new pg.Pool({
  host: "127.0.0.1",
  port: 5433,
  database: "ledgershield",
  user,
  password,
  max: 5,
  connectionTimeoutMillis: 2_000,
  statement_timeout: 2_000,
  query_timeout: 3_000,
});

pool.on("error", () => console.error("An idle PostgreSQL connection failed."));

const app = createApp(() => pool.query("SELECT 1"));
const server = app.listen(3001, "127.0.0.1", () => {
  console.info("LedgerShield backend listening on http://127.0.0.1:3001");
});

server.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
  void pool.end();
});

function shutdown() {
  server.close(() => void pool.end());
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
