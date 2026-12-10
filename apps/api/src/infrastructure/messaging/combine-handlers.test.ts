import { describe, expect, it } from "vitest";
import { combineHandlers } from "./combine-handlers.ts";
import type { OutboxEvent, OutboxHandler } from "./outbox.worker.ts";

const event = (eventType: string): OutboxEvent => ({ id: "e1", eventType, payload: {} });

describe("combining consumers that listen to the same event type", () => {
  it("runs every consumer of a type, in the order given", async () => {
    const calls: string[] = [];
    const a: OutboxHandler = async () => void calls.push("a");
    const b: OutboxHandler = async () => void calls.push("b");
    await combineHandlers({ x: a }, { x: b })["x"]!(event("x"));
    expect(calls).toEqual(["a", "b"]);
  });

  it("keeps types that only one consumer handles", async () => {
    const calls: string[] = [];
    const handlers = combineHandlers({ x: async () => void calls.push("x") }, { y: async () => void calls.push("y") });
    expect(Object.keys(handlers).sort()).toEqual(["x", "y"]);
    await handlers["y"]!(event("y"));
    expect(calls).toEqual(["y"]);
  });

  it("stops at the first failure and passes the error on, so the whole event is retried", async () => {
    const calls: string[] = [];
    const boom = new Error("boom");
    const handlers = combineHandlers(
      { x: async () => void calls.push("a") },
      { x: async () => { throw boom; } },
      { x: async () => void calls.push("c") },
    );
    await expect(handlers["x"]!(event("x"))).rejects.toBe(boom);
    expect(calls).toEqual(["a"]);
  });
});
