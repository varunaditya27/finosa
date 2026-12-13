import type { RequestListener } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../app.ts";
import { startServer } from "../../testing/start-server.ts";
import { createTestLogger } from "../../testing/test-logger.ts";
import { createPrismaClient } from "../database/client.ts";
import { withCors } from "./cors.ts";

const ORIGIN = "https://app.example.com";
const inner: RequestListener = (_req, res) => res.writeHead(200).end("inner");

let server: Awaited<ReturnType<typeof startServer>> | undefined;
afterEach(() => server?.close());

const get = (init: RequestInit = {}) => fetch(`${server!.baseUrl}/x`, init);

describe("withCors", () => {
  it("adds nothing when no origin is allowed", async () => {
    server = await startServer(withCors(inner, []));
    const res = await get({ headers: { origin: ORIGIN } });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("vary")).toBeNull();
  });

  it("names an allowed origin, varies on it, and lets the page read the headers it needs", async () => {
    server = await startServer(withCors(inner, [ORIGIN]));
    const res = await get({ headers: { origin: ORIGIN } });
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(res.headers.get("vary")).toContain("Origin");
    expect(res.headers.get("access-control-expose-headers")).toMatch(/retry-after/i);
  });

  it("gives a different origin no permission", async () => {
    server = await startServer(withCors(inner, [ORIGIN]));
    const res = await get({ headers: { origin: "https://evil.example.com" } });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("vary")).toContain("Origin");
  });

  it("does not match an origin that only starts with an allowed one", async () => {
    server = await startServer(withCors(inner, [ORIGIN]));
    const res = await get({ headers: { origin: `${ORIGIN}.evil.com` } });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("adds nothing for a caller that sends no origin, such as the phone app", async () => {
    server = await startServer(withCors(inner, [ORIGIN]));
    expect((await get()).headers.get("access-control-allow-origin")).toBeNull();
  });

  it("answers an allowed origin's preflight itself", async () => {
    server = await startServer(withCors(inner, [ORIGIN]));
    const res = await get({
      method: "OPTIONS",
      headers: { origin: ORIGIN, "access-control-request-method": "POST", "access-control-request-headers": "authorization" },
    });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(res.headers.get("access-control-allow-methods")).toBe("GET, POST, PATCH, OPTIONS");
    const allowed = res.headers.get("access-control-allow-headers")!.toLowerCase();
    for (const name of ["authorization", "content-type", "idempotency-key", "x-request-id"]) expect(allowed).toContain(name);
    expect(Number(res.headers.get("access-control-max-age"))).toBeGreaterThan(0);
  });

  it("leaves a plain OPTIONS request from an allowed origin to the normal handler", async () => {
    server = await startServer(withCors(inner, [ORIGIN]));
    const res = await get({ method: "OPTIONS", headers: { origin: ORIGIN } });
    expect(await res.text()).toBe("inner");
  });

  it("passes a preflight from another origin on, with no permission", async () => {
    server = await startServer(withCors(inner, [ORIGIN]));
    const res = await get({
      method: "OPTIONS",
      headers: { origin: "https://evil.example.com", "access-control-request-method": "POST" },
    });
    expect(await res.text()).toBe("inner");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("in the app", () => {
  const db = createPrismaClient(process.env.TEST_DATABASE_URL ?? "");

  it("lets a page read a 401 and answers a preflight without a token", async () => {
    server = await startServer(createApp({ logger: createTestLogger().logger, db, allowedOrigins: [ORIGIN] }));
    const refused = await fetch(`${server.baseUrl}/api/v1/accounts`, { headers: { origin: ORIGIN } });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("access-control-allow-origin")).toBe(ORIGIN);

    const preflight = await fetch(`${server.baseUrl}/api/v1/accounts`, {
      method: "OPTIONS",
      headers: { origin: ORIGIN, "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
    });
    expect(preflight.status).toBe(204);
  });

  it("sends no permission headers by default", async () => {
    server = await startServer(createApp({ logger: createTestLogger().logger, db }));
    const res = await fetch(`${server.baseUrl}/health`, { headers: { origin: ORIGIN } });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});
