import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  HUB_PROXY_PREFIX,
  createHubProxyHandler,
  proxyUpstreamPath,
  registerModelHubProxy,
} from "./web-proxy.mjs";

async function listen(handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

const origin = (server) => `http://127.0.0.1:${server.address().port}`;

test("proxyUpstreamPath strips only the dedicated prefix and normalizes dot segments", () => {
  assert.equal(proxyUpstreamPath(HUB_PROXY_PREFIX), "/");
  assert.equal(proxyUpstreamPath(HUB_PROXY_PREFIX + "?x=1"), "/?x=1");
  assert.equal(proxyUpstreamPath(HUB_PROXY_PREFIX + "/healthz"), "/healthz");
  assert.equal(proxyUpstreamPath(HUB_PROXY_PREFIX + "/accounts/signin/anthropic?x=1"), "/accounts/signin/anthropic?x=1");
  assert.equal(proxyUpstreamPath(HUB_PROXY_PREFIX + "x/healthz"), null, "prefix must end at a path boundary");
  assert.equal(proxyUpstreamPath(HUB_PROXY_PREFIX + "/../accounts"), null, "normalized path escapes the prefix");
  assert.equal(proxyUpstreamPath("/accounts"), null);
  assert.equal(proxyUpstreamPath("http://["), null);
});

test("same-origin bridge forwards method, path, query, headers and body; fills in the owning DSH origin", async () => {
  const seen = [];
  const upstream = await listen(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const entry = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
    seen.push(entry);
    res.writeHead(202, { "content-type": "application/json", "x-hub-reply": "yes" });
    res.end(JSON.stringify({ ok: true, seen: entry }));
  });
  const bridge = await listen(createHubProxyHandler({
    port: upstream.address().port,
    getOrigin: () => "http://127.0.0.1:49175",
  }));
  try {
    const first = await fetch(origin(bridge) + HUB_PROXY_PREFIX + "/accounts/signin?x=1", {
      method: "POST",
      headers: { "content-type": "application/json", "x-dsh-model-hub": "1" },
      body: '{"provider":"anthropic"}',
    });
    assert.equal(first.status, 202);
    assert.equal(first.headers.get("x-hub-reply"), "yes");
    assert.equal(first.headers.get("x-dsh-model-hub-proxy-origin"), "http://127.0.0.1:49175");
    const reply = await first.json();
    assert.equal(reply.seen.method, "POST");
    assert.equal(reply.seen.url, "/accounts/signin?x=1");
    assert.equal(reply.seen.headers.host, `127.0.0.1:${upstream.address().port}`);
    assert.equal(reply.seen.headers["x-dsh-model-hub"], "1");
    assert.equal(reply.seen.headers["content-type"], "application/json");
    assert.equal(reply.seen.headers.origin, "http://127.0.0.1:49175", "missing Origin is filled from the owning DSH instance");
    assert.equal(reply.seen.body, '{"provider":"anthropic"}');

    const second = await fetch(origin(bridge) + HUB_PROXY_PREFIX + "/accounts/refresh", {
      method: "POST",
      headers: {
        origin: "http://localhost:3080",
        "content-type": "application/json",
        "x-dsh-model-hub": "1",
      },
      body: "{}",
    });
    assert.equal(second.status, 202);
    assert.equal(seen[1].url, "/accounts/refresh");
    assert.equal(seen[1].headers.origin, "http://localhost:3080", "an explicit Origin is preserved for the hub's allowlist check");
  } finally {
    await close(bridge);
    await close(upstream);
  }
});

test("same-origin bridge refuses paths outside its prefix and reports an unavailable loopback hub as 502 JSON", async () => {
  const probe = await listen((_req, res) => res.end());
  const unavailablePort = probe.address().port;
  await close(probe);
  const bridge = await listen(createHubProxyHandler({ port: unavailablePort }));
  try {
    const outside = await fetch(origin(bridge) + "/accounts");
    assert.equal(outside.status, 404);
    assert.deepEqual(await outside.json(), { error: "not found" });
    const failed = await fetch(origin(bridge) + HUB_PROXY_PREFIX + "/healthz");
    assert.equal(failed.status, 502);
    assert.deepEqual(await failed.json(), { error: "model hub API unavailable" });
  } finally {
    await close(bridge);
  }
});

test("registerModelHubProxy mounts a session-authenticated prefix route and returns its disposer", () => {
  let route;
  let disposed = 0;
  const webServer = { register(value) { route = value; return () => { disposed++; }; } };
  const dispose = registerModelHubProxy(webServer, { port: 8185 });
  assert.equal(route.kind, "prefix");
  assert.equal(route.path, HUB_PROXY_PREFIX);
  assert.equal(route.auth, "required");
  assert.equal(typeof route.handler, "function");
  dispose();
  assert.equal(disposed, 1);
  assert.equal(registerModelHubProxy({}, { port: 8185 }), null, "older DSH without register is skipped");
  assert.equal(registerModelHubProxy(undefined, { port: 8185 }), null);
});
