import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const settings = [1, 2].map((org) => `LS_ML_TOKEN_ORG${org}=${randomBytes(32).toString("hex")}`);
try {
  writeFileSync(new URL("../.env.ml", import.meta.url), settings.join("\n") + "\n", { flag: "wx", mode: 0o600 });
  console.log("Created private loopback ML credentials.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log("Using existing private ML credentials.");
}
