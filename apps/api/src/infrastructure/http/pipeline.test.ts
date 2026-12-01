import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HttpError } from "./http-error.ts";
import { withRequestHandling } from "./pipeline.ts";
import { startServer } from "../../testing/start-server.ts";
import { createTestLogger } from "../../testing/test-logger.ts";

const { logger, lines } = createTestLogger();
let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  server = await startServer(
    withRequestHandling((req) => {
      if (req.url?.startsWith("/known")) throw new HttpError(422, "Unprocessable Content", { detail: "amount must be positive" });
      if (req.url === "/async") return Promise.reject(new Error("db password is hunter2"));
      throw new Error("db password is hunter2");
    }, logger),
  );
});

afterAll(() => server.close());

describe("withRequestHandling", () => {
  it("gives every response a request id header", async () => {
    const res = await fetch(`${server.baseUrl}/known`);
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("keeps a safe request id sent by the client", async () => {
    const res = await fetch(`${server.baseUrl}/known`, { headers: { "x-request-id": "app-123" } });
    expect(res.headers.get("x-request-id")).toBe("app-123");
  });

  it("replaces an unsafe request id sent by the client", async () => {
    const res = await fetch(`${server.baseUrl}/known`, { headers: { "x-request-id": "bad id\twith spaces" } });
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("turns a known HttpError into a problem document with the request id", async () => {
    const res = await fetch(`${server.baseUrl}/known`);
    expect(res.status).toBe(422);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(await res.json()).toEqual({
      type: "about:blank",
      title: "Unprocessable Content",
      status: 422,
      detail: "amount must be positive",
      requestId: res.headers.get("x-request-id"),
    });
  });

  it("hides the cause of an unexpected error and logs it", async () => {
    lines.length = 0;
    const res = await fetch(`${server.baseUrl}/boom`);
    const text = await res.text();
    expect(res.status).toBe(500);
    expect(text).not.toContain("hunter2");
    expect(JSON.parse(text).title).toBe("Internal Server Error");
    const logged = lines.find((line) => line["level"] === 50);
    expect(JSON.stringify(logged)).toContain("hunter2");
    expect(logged?.["requestId"]).toBe(res.headers.get("x-request-id"));
  });

  it("also catches a rejected promise", async () => {
    const res = await fetch(`${server.baseUrl}/async`);
    expect(res.status).toBe(500);
  });

  it("logs one completion line per request with method, path and status", async () => {
    lines.length = 0;
    const res = await fetch(`${server.baseUrl}/known?secret=1`);
    await res.text();
    const done = lines.find((line) => line["msg"] === "request completed");
    expect(done).toMatchObject({ method: "GET", path: "/known", status: 422, requestId: res.headers.get("x-request-id") });
  });
});
