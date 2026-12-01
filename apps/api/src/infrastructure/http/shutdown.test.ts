import { describe, expect, it } from "vitest";
import { closeServer } from "./shutdown.ts";
import { startServer } from "../../testing/start-server.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("closeServer", () => {
  it("lets a running request finish, then refuses new connections", async () => {
    const { server, baseUrl } = await startServer(async (_req, res) => {
      await wait(150);
      res.end("done");
    });
    const running = fetch(baseUrl);
    await wait(30);

    const outcome = await closeServer(server, 5000);

    expect(outcome).toBe("clean");
    expect(await (await running).text()).toBe("done");
    await expect(fetch(baseUrl)).rejects.toThrow();
  });

  it("cuts off a request that outlives the deadline", async () => {
    const { server, baseUrl } = await startServer(() => {});
    const hung = fetch(baseUrl);
    await wait(30);

    const outcome = await closeServer(server, 100);

    expect(outcome).toBe("forced");
    await expect(hung).rejects.toThrow();
  });
});
