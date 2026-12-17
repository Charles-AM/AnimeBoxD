import { test } from "node:test";
import assert from "node:assert/strict";
import { handler } from "../../netlify/functions/notify.mjs";

test("notification endpoint rejects requests without authentication", async () => {
  assert.equal((await handler({ httpMethod: "GET", headers: {} })).statusCode, 405);
  assert.equal((await handler({ httpMethod: "POST", headers: {} })).statusCode, 401);
});

test("notification endpoint rejects unconfigured delivery", async () => {
  const result = await handler({ httpMethod: "POST", headers: { authorization: "Bearer test" }, body: "{}" });
  assert.equal(result.statusCode, 503);
});
