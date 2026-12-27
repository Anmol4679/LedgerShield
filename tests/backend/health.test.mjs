import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createApp } from "../../backend/dist/app.js";

const cases = [
  {
    name: "returns 200 when the database check succeeds",
    checkDatabase: async () => {},
    status: 200,
    body: { status: "ok", database: "up" },
  },
  {
    name: "returns 503 with a generic response when the database check fails",
    checkDatabase: async () => {
      throw new Error("internal connection error");
    },
    status: 503,
    body: { status: "unavailable", database: "down" },
  },
];

for (const { name, checkDatabase, status, body } of cases) {
  test(name, async (context) => {
    const server = createApp(checkDatabase).listen(0, "127.0.0.1");
    context.after(() => new Promise((resolve) => server.close(resolve)));
    await once(server, "listening");

    const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), body);
  });
}
