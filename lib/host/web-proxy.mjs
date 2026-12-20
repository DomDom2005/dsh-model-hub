/**
 * Same-origin bridge from DSH's authenticated webserver to the loopback hub API.
 *
 * The browser UI cannot always call http://127.0.0.1:8185 itself: DSH 0.3 serves Web
 * with `connect-src 'self'`, and Desktop renders the UI from the privileged custom
 * origin dsh-app://app. This route is mounted on DSH's own webserver (which requires
 * an authenticated DSH session) and forwards only its dedicated path prefix.
 */
import { request as httpRequest } from "node:http";

export const HUB_PROXY_PREFIX = "/__dsh-model-hub";

/**
 * Turn a request URL received by the proxy route into the loopback hub path.
 * @param {string | undefined} rawUrl - the request target as received by Node's HTTP server.
 * @returns {string | null} path plus query for the hub API, or null when it is outside the proxy prefix.
 */
export function proxyUpstreamPath(rawUrl) {
  let target;
  try {
    target = new URL(rawUrl || "/", "http://dsh.invalid");
  } catch {
    return null;
  }
  if (target.pathname !== HUB_PROXY_PREFIX && !target.pathname.startsWith(HUB_PROXY_PREFIX + "/")) return null;
  return (target.pathname.slice(HUB_PROXY_PREFIX.length) || "/") + target.search;
}

/**
 * Create the HTTP handler used by the DSH webserver route.
 * @param {{ port: number, getOrigin?: () => string | null }} options - loopback hub port and this DSH instance's origin.
 * @returns {import("node:http").RequestListener} handler forwarding to the loopback hub.
 */
export function createHubProxyHandler({ port, getOrigin = () => null }) {
  return (req, res) => {
    const path = proxyUpstreamPath(req.url);
    if (path === null) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end('{"error":"not found"}');
      return;
    }
    let proxyOrigin = getOrigin();
    if (!proxyOrigin) {
      try {
        proxyOrigin = new URL(`http://${req.headers.host || ""}`).origin;
      } catch {
        proxyOrigin = null;
      }
    }
    const headers = { ...req.headers, host: `127.0.0.1:${port}` };
    if (!headers.origin) {
      // DSH's protocol bridge removes Origin on the way to the webserver. The hub's
      // loopback API still requires the owning DSH origin for POST and pending sign-in reads.
      if (proxyOrigin) headers.origin = proxyOrigin;
    }
    const upstream = httpRequest({
      hostname: "127.0.0.1",
      port,
      method: req.method,
      path,
      headers,
    }, (reply) => {
      const replyHeaders = { ...reply.headers };
      // Tell the Desktop UI which DSH backend serves this proxy route, so a hub
      // owned by another instance is still detected even though location.origin is custom.
      if (proxyOrigin) replyHeaders["x-dsh-model-hub-proxy-origin"] = proxyOrigin;
      res.writeHead(reply.statusCode || 502, replyHeaders);
      reply.pipe(res);
    });
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
      if (!res.writableEnded) res.end('{"error":"model hub API unavailable"}');
    });
    req.on("error", () => upstream.destroy());
    res.on("close", () => {
      if (!res.writableEnded) upstream.destroy();
    });
    req.pipe(upstream);
  };
}

/**
 * Register the same-origin hub route when this DSH version exposes the webserver seam.
 * @param {object | undefined} webServer - DSH's webserver service.
 * @param {{ port: number, getOrigin?: () => string | null }} options - forwarded to the handler.
 * @returns {(() => void) | null} the route disposer, or null when webserver registration is unavailable.
 */
export function registerModelHubProxy(webServer, options) {
  if (!webServer || typeof webServer.register !== "function") return null;
  return webServer.register({
    kind: "prefix",
    path: HUB_PROXY_PREFIX,
    auth: "required",
    handler: createHubProxyHandler(options),
  });
}
