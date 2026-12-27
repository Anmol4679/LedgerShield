import { indexStatus } from "./api.js";
import { createPool } from "./database.js";
const pool = createPool("api");
try {
  const status = await indexStatus(pool);
  console.log(JSON.stringify(status, null, 2));
  if (status.postgres !== "up" || status.fabricGateway !== "up" || !status.checkpointConsistent) process.exitCode = 1;
} finally { await pool.end(); }
