import { createHash, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import type { Organization } from "./records.js";

export const roles = ["account-admin", "payment-operator", "risk-assessor", "reviewer"] as const;
export type Role = typeof roles[number];
export interface Principal {
  name: string;
  org: 1 | 2;
  msp: Organization;
  role: Role;
}

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

const digestToken = (value: string) => createHash("sha256").update(value).digest();

export function localAuth(env = process.env): RequestHandler {
  const credentials = ([1, 2] as const).flatMap((org) => roles.map((role) => {
    const name = `ORG${org}_${role.toUpperCase().replaceAll("-", "_")}`;
    const secret = env[`LS_TOKEN_${name}`];
    if (!secret || !/^[a-f0-9]{64}$/.test(secret)) throw new Error("Set the Phase 3 local demo credentials");
    return { digest: digestToken(secret), principal: { name, org, msp: `Org${org}MSP`, role } satisfies Principal };
  }));
  if (new Set(credentials.map((entry) => entry.digest.toString("hex"))).size !== credentials.length) {
    throw new Error("Phase 3 demo credentials must be distinct");
  }
  return (request, response, next) => {
    const supplied = /^Bearer ([a-f0-9]{64})$/i.exec(request.get("authorization") ?? "");
    const candidate = digestToken(supplied?.[1] ?? "");
    let matched: Principal | undefined;
    for (const entry of credentials) {
      if (timingSafeEqual(candidate, entry.digest)) matched = entry.principal;
    }
    if (!matched) {
      response.set("WWW-Authenticate", 'Bearer realm="LedgerShield"');
      return next(new HttpError(401, "INVALID_CREDENTIALS", "Valid demo credentials are required."));
    }
    response.locals.principal = matched;
    next();
  };
}

export function limitRequests(maximum: number, key: (request: Request, response: Response) => string): RequestHandler {
  let minute = -1;
  const counts = new Map<string, number>();
  return (request, response, next) => {
    const now = Math.floor(Date.now() / 60_000);
    if (minute !== now) {
      counts.clear();
      minute = now;
    }
    const bucket = key(request, response);
    const used = (counts.get(bucket) ?? 0) + 1;
    counts.set(bucket, used);
    if (used > maximum) {
      response.set("Retry-After", String(60 - Math.floor(Date.now() / 1000) % 60));
      return next(new HttpError(429, "RATE_LIMITED", "Try again in the next rate window."));
    }
    next();
  };
}
