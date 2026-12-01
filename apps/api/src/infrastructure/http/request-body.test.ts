import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { withRequestHandling } from "./pipeline.ts";
import { parseWith, readJsonBody } from "./request-body.ts";
import { sendJson } from "./response.ts";
import { amountMinorSchema } from "../../shared/money.ts";
import { startServer } from "../../testing/start-server.ts";
import { createTestLogger } from "../../testing/test-logger.ts";

const schema = z.object({ amountMinor: amountMinorSchema });
let server: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  server = await startServer(
    withRequestHandling(async (req, res) => {
      const body = parseWith(schema, await readJsonBody(req, 1024));
      sendJson(res, 200, { amountMinor: String(body.amountMinor) });
    }, createTestLogger().logger),
  );
});

afterAll(() => server.close());

const post = (body: string, headers: Record<string, string> = { "content-type": "application/json" }) =>
  fetch(server.baseUrl, { method: "POST", headers, body });

describe("reading and checking a JSON body", () => {
  it("returns typed data for a valid body", async () => {
    const res = await post(JSON.stringify({ amountMinor: "12550" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ amountMinor: "12550" });
  });

  it("accepts a content type with a charset", async () => {
    const res = await post(JSON.stringify({ amountMinor: "1" }), { "content-type": "application/json; charset=utf-8" });
    expect(res.status).toBe(200);
  });

  it("answers 415 when the content type is not JSON", async () => {
    const res = await post("amountMinor=1", { "content-type": "text/plain" });
    expect(res.status).toBe(415);
  });

  it("answers 400 for malformed JSON", async () => {
    expect((await post("{not json")).status).toBe(400);
  });

  it("answers 400 for an empty body", async () => {
    expect((await post("")).status).toBe(400);
  });

  it("answers 413 when the declared size is over the limit", async () => {
    const res = await post(JSON.stringify({ amountMinor: "1", pad: "x".repeat(2000) }));
    expect(res.status).toBe(413);
  });

  it("answers 413 when a streamed body without a declared size grows over the limit", async () => {
    const chunk = new TextEncoder().encode("x".repeat(600));
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const res = await fetch(server.baseUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
  });

  it("answers 422 and lists the fields that failed", async () => {
    const res = await post(JSON.stringify({ amountMinor: "125.50" }));
    expect(res.status).toBe(422);
    const problem = (await res.json()) as { errors: unknown };
    expect(problem.errors).toEqual([{ path: "amountMinor", message: expect.any(String) }]);
  });

  it("answers 422 for a JSON number instead of text", async () => {
    expect((await post(JSON.stringify({ amountMinor: 12550 }))).status).toBe(422);
  });
});
