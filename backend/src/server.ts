import { createApp } from "./app.js";
import { createApi } from "./api.js";
import { createPool } from "./database.js";

const phase3 = Boolean(process.env.LS_API_PASSWORD);
const pool = createPool(phase3 ? "api" : "bootstrap");
const app = createApp(() => pool.query("SELECT 1"), phase3 ? createApi({ pool }) : undefined);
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
