import type { RequestListener } from "node:http";

const METHODS = "GET, POST, PATCH, OPTIONS";
const REQUEST_HEADERS = "authorization, content-type, idempotency-key, x-request-id";
// A page can read only a few response headers unless they are listed here.
const READABLE_HEADERS = "retry-after, x-request-id";
const PREFLIGHT_CACHE_SECONDS = 600;

/**
 * Lets the pages at the listed origins call the API from a browser. Only a browser enforces this; the phone app sends no
 * Origin header and is not affected. An empty list adds nothing at all.
 */
export function withCors(listener: RequestListener, allowedOrigins: readonly string[]): RequestListener {
  if (allowedOrigins.length === 0) return listener;
  const allowed = new Set(allowedOrigins);

  return (req, res) => {
    // The answer depends on the caller's origin, so a shared cache must not reuse it for another one.
    res.setHeader("vary", "Origin");
    const origin = req.headers.origin;
    if (origin === undefined || !allowed.has(origin)) return listener(req, res);

    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-expose-headers", READABLE_HEADERS);
    const isPreflight = req.method === "OPTIONS" && req.headers["access-control-request-method"] !== undefined;
    if (!isPreflight) return listener(req, res);

    res.writeHead(204, {
      "access-control-allow-methods": METHODS,
      "access-control-allow-headers": REQUEST_HEADERS,
      "access-control-max-age": String(PREFLIGHT_CACHE_SECONDS),
    });
    res.end();
  };
}
