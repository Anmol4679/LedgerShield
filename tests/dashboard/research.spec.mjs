import { test, expect } from "@playwright/test";

test("authenticated research panels render actual Phase 6 artifacts", async ({ page }) => {
  const token = process.env.LS_TOKEN_ORG1_REVIEWER;
  expect(Boolean(token)).toBe(true);
  const denied = await page.request.get("/api/research/phase6/ml");
  expect(denied.status()).toBe(401);
  const request = await page.request.get("/api/research/phase6/ml", { headers: { Authorization: "Bearer " + token } });
  expect(request.ok()).toBe(true);
  const ml = await request.json();
  const ledgerRequest = await page.request.get("/api/research/phase6/ledger", { headers: { Authorization: "Bearer " + token } });
  expect(ledgerRequest.ok()).toBe(true);
  const ledger = await ledgerRequest.json();
  expect(ledger.complete).toBe(true);
  await page.goto("/#/analytics");
  await page.getByLabel("Demo access token").fill(token);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Phase 6 model evaluation" })).toBeVisible();
  const logistic = page.getByRole("row").filter({ hasText: ml.models["lr-transaction"].label });
  await expect(logistic).toContainText(ml.models["lr-transaction"].test.averagePrecision.toFixed(3));
  await page.getByText("Show benchmark figures", { exact: true }).click();
  await expect(page.getByRole("img", { name: "Graph feature ablation" })).toBeVisible();
  await expect.poll(() => page.locator(".research-figures img").evaluateAll(images =>
    images.filter(image => image.naturalWidth > 0).length)).toBe(4);

  await page.getByRole("link", { name: "System Health" }).click();
  await expect(page.getByRole("heading", { name: "Phase 6 ledger benchmark" })).toBeVisible();
  const first = ledger.synthetic[0];
  await expect(page.getByRole("row").filter({ hasText: first.combined.validTps.toFixed(2) }).first()).toBeVisible();
  await page.getByText("Show benchmark figures", { exact: true }).click();
  await expect(page.getByRole("img", { name: "Fabric validated throughput" })).toBeVisible();
  await expect.poll(() => page.locator(".research-figures img").evaluateAll(images =>
    images.filter(image => image.naturalWidth > 0).length)).toBe(4);
  const invalid = await page.request.get("/api/research/phase6/charts/unlisted", { headers: { Authorization: "Bearer " + token } });
  expect(invalid.status()).toBe(400);
});
