import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";

export function apiClient(base = "http://127.0.0.1:3001") {
  const url = new URL(base);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") throw new Error("Use the local LedgerShield HTTP listener");
  return async (org, role, path, body, options = {}) => {
    const name = `LS_TOKEN_ORG${org}_${role.toUpperCase().replaceAll("-", "_")}`;
    const secret = options.token ?? process.env[name];
    if (!secret) throw new Error("Load the private Phase 3 credentials first");
    const response = await fetch(new URL(`/api${path}`, url), {
      redirect: "error",
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json", "Idempotency-Key": options.key ?? randomUUID() }),
        ...options.headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(100_000),
    });
    return { status: response.status, body: await response.json() };
  };
}

export async function until(check, predicate, seconds = 25) {
  const end = Date.now() + 1000 * seconds;
  for (;;) {
    const value = await check();
    if (predicate(value)) return value;
    if (Date.now() >= end) throw new Error("Projection did not reach the expected state");
    await setTimeout(150);
  }
}
