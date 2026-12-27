import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir:"./tests/dashboard",
  testMatch:"*.spec.mjs",
  workers:1,
  timeout:300_000,
  expect:{timeout:15_000},
  reporter:"list",
  outputDir:".phase5/playwright",
  use:{
    baseURL:"http://127.0.0.1:5173",
    viewport:{width:1440,height:1040},
    colorScheme:"light",
    channel:"chromium",
    screenshot:"off",
    video:"off",
    trace:"off",
  },
});
