import { CHANNEL, createPool } from "./database.js";
import { runIndexer } from "./indexer.js";

const pool = createPool("indexer");
const signal = new AbortController();
process.once("SIGINT", () => signal.abort());
process.once("SIGTERM", () => signal.abort());
const once = process.argv.includes("--once");
let pending: Promise<unknown> | undefined;
function reportHeartbeat() {
  if (pending) return;
  pending = pool.query(`INSERT INTO indexer_heartbeat(channel,observed_at) VALUES ($1,clock_timestamp())
    ON CONFLICT(channel) DO UPDATE SET observed_at=EXCLUDED.observed_at`, [CHANNEL])
    .catch(() => console.warn("Indexer heartbeat unavailable."))
    .finally(() => { pending = undefined; });
}
const timer = once ? undefined : setInterval(reportHeartbeat, 5000);
if (!once) reportHeartbeat();
try {
  await runIndexer(pool, signal.signal, once);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Indexer stopped.");
  process.exitCode = 1;
} finally {
  clearInterval(timer);
  await pending;
  await pool.end();
}
