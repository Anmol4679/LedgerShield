import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const roles = ["ACCOUNT_ADMIN", "PAYMENT_OPERATOR", "RISK_ASSESSOR", "REVIEWER"];
const names = ["INDEXER_PASSWORD", "API_PASSWORD",
  ...[1, 2].flatMap((org) => roles.map((role) => `TOKEN_ORG${org}_${role}`))];
const values = names.map((name) => `LS_${name}=${randomBytes(32).toString("hex")}`);
try {
  writeFileSync(new URL("../.env.phase3", import.meta.url), values.join("\n") + "\n", { flag: "wx", mode: 0o600 });
  console.log("Created private Phase 3 configuration.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log("Using existing Phase 3 configuration.");
}
