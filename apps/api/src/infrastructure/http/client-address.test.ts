import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { clientAddress } from "./client-address.ts";

const request = (remoteAddress: string | undefined, forwardedFor?: string) =>
  ({ socket: { remoteAddress }, headers: forwardedFor === undefined ? {} : { "x-forwarded-for": forwardedFor } }) as unknown as IncomingMessage;

describe("clientAddress", () => {
  it("uses the connection address and ignores the header when no proxy is trusted", () => {
    expect(clientAddress(request("198.51.100.7", "6.6.6.6"), 0)).toBe("198.51.100.7");
  });

  it("reads the last entry behind one trusted proxy, not an entry the caller wrote", () => {
    expect(clientAddress(request("10.0.0.1", "6.6.6.6, 203.0.113.9"), 1)).toBe("203.0.113.9");
  });

  it("skips one entry per trusted proxy", () => {
    expect(clientAddress(request("10.0.0.2", "6.6.6.6, 203.0.113.9, 10.0.0.1"), 2)).toBe("203.0.113.9");
  });

  it("falls back to the connection address when the header has fewer entries than trusted proxies", () => {
    expect(clientAddress(request("10.0.0.1"), 1)).toBe("10.0.0.1");
    expect(clientAddress(request("10.0.0.1", "203.0.113.9"), 2)).toBe("10.0.0.1");
  });

  it("copes with a missing connection address", () => {
    expect(clientAddress(request(undefined), 0)).toBe("unknown");
  });
});
