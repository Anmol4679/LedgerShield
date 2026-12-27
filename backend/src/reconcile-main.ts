import { createPool } from "./database.js";
import { reconcile } from "./reconcile.js";

const pool = createPool("api");
try {
  const result = await reconcile(pool);
  console.log(JSON.stringify(result, null, 2));
  if (!result.matches) process.exitCode = 2;
} catch (error) {
  console.error(error instanceof Error && /^(Wait for|Projection checkpoint|Fabric advanced)/.test(error.message)
    ? error.message : "Reconciliation could not read a stable ledger and projection.");
  process.exitCode = 1;
} finally {
  await pool.end();
}
