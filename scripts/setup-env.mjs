import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const envFile = new URL("../.env", import.meta.url);
const password = randomBytes(24).toString("hex");

try {
  writeFileSync(
    envFile,
    `POSTGRES_USER=ledgershield_dev\nPOSTGRES_PASSWORD=${password}\n`,
    { flag: "wx", mode: 0o600 },
  );
  console.info("Created the root .env for local PostgreSQL.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.info("The root .env already exists.");
}
