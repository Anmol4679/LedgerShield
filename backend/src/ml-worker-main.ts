import { createPool } from "./database.js";
import { resumeAssessment, runAssessmentWorker, workerStatus } from "./ml-jobs.js";

import { id } from "./records.js";

const pool = createPool("api");
const controller = new AbortController();
process.once("SIGTERM", () => controller.abort());
process.once("SIGINT", () => controller.abort());
try {
  if (process.argv.includes("--status")) console.log(JSON.stringify(await workerStatus(pool),null,2));
  else if (process.argv[2] === "--resume") {
    console.log(JSON.stringify({ resumed: await resumeAssessment(pool,id.parse(process.argv[3])) }));
  } else await runAssessmentWorker(pool,controller.signal);
} catch {
  console.error("ML worker startup failed. Check the database and pinned loopback model configuration.");
  process.exitCode=1;
} finally { await pool.end(); }
