import { createPool } from "./database.js";
import { runIndexer } from "./indexer.js";

const pool = createPool("indexer");
const signal = new AbortController();
process.once("SIGINT", () => signal.abort());
process.once("SIGTERM", () => signal.abort());
try {
  await runIndexer(pool, signal.signal, process.argv.includes("--once"));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Indexer stopped.");
  process.exitCode = 1;
} finally {
  await pool.end();
}
