import type { IncomingMessage } from "node:http";

/**
 * Each trusted proxy appends the address it saw, so the caller's address is `trustedProxyHops` entries from the right.
 * Entries further left were written by the caller and can be fake. With no trusted proxy there is no such entry,
 * so the header is ignored and the connection address is used.
 */
export function clientAddress(req: IncomingMessage, trustedProxyHops: number): string {
  const direct = req.socket.remoteAddress ?? "unknown";

  const forwarded = String(req.headers["x-forwarded-for"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return forwarded[forwarded.length - trustedProxyHops] ?? direct;
}
