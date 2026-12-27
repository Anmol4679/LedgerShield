import { readFile } from "node:fs/promises";

const path = process.argv[2] ?? ".phase4a/run-v2/inference-request.json";
const request = JSON.parse(await readFile(path, "utf8"));
const token = process.env[request.payment.senderMSP === "Org1MSP" ? "LS_ML_TOKEN_ORG1" : "LS_ML_TOKEN_ORG2"];
if (!token) throw new Error("Load the private ML credentials first");
const response = await fetch("http://127.0.0.1:8000/v1/assessments", {
  method: "POST",
  redirect: "error",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify(request),
});
if (!response.ok) throw new Error(`ML assessment failed with HTTP ${response.status}`);
console.log(JSON.stringify(await response.json(), null, 2));
