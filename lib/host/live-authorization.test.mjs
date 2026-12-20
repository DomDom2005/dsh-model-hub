import test from "node:test";
import assert from "node:assert/strict";
import { liveAuthorization } from "./live-authorization.mjs";

test("authorization facade looks up the active service on every call, not the captured one", async () => {
  const calls = [];
  const service = (name) => ({
    begin(request) { calls.push([name, "begin", request]); return Promise.resolve({ status: "authorized", name }); },
    list() { calls.push([name, "list"]); return [{ key: name }]; },
    describe(key) { calls.push([name, "describe", key]); return { key }; },
    cancel(key) { calls.push([name, "cancel", key]); },
  });
  const first = service("first");
  const current = service("current");
  let active = first;
  const ctx = { get(name) { return name === "authorization" ? active : undefined; } };
  const auth = liveAuthorization(ctx, first);

  const request = { key: "llm-pi-ai/anthropic", method: "oauth" };
  assert.equal((await auth.begin(request)).name, "first");
  assert.deepEqual(auth.list(), [{ key: "first" }]);
  active = current;
  assert.equal((await auth.begin(request)).name, "current");
  assert.deepEqual(auth.list(), [{ key: "current" }]);
  assert.deepEqual(auth.describe("k"), { key: "k" });
  auth.cancel("k");
  assert.deepEqual(calls, [
    ["first", "begin", request],
    ["first", "list"],
    ["current", "begin", request],
    ["current", "list"],
    ["current", "describe", "k"],
    ["current", "cancel", "k"],
  ]);
});

test("authorization facade falls back to the injected service, and reports a missing service as 503", async () => {
  const fallback = { begin() { return Promise.resolve({ status: "authorized" }); }, list: () => [{ key: "injected" }], describe: () => ({}), cancel: () => {} };
  const withFallback = liveAuthorization({ get: () => undefined }, fallback);
  assert.deepEqual(withFallback.list(), [{ key: "injected" }]);
  const missing = liveAuthorization({ get: () => undefined }, undefined);
  assert.throws(() => missing.list(), (error) => error.status === 503 && /not available/.test(error.message));
});
