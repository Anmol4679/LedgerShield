import express from "express";
import type { Router } from "express";

export function createApp(checkDatabase: () => Promise<unknown>, api?: Router) {
  const app = express();
  app.disable("x-powered-by");

  app.get("/health", async (_request, response) => {
    response.set("Cache-Control", "no-store");

    try {
      await checkDatabase();
      response.json({ status: "ok", database: "up" });
    } catch {
      response.status(503).json({ status: "unavailable", database: "down" });
    }
  });

  if (api) app.use("/api", api);
  return app;
}
