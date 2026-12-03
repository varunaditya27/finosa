import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";

const DATABASE_URL = "postgresql://user:pass@127.0.0.1:5450/finosa_dev";

describe("loadConfig", () => {
  it("defaults the port to 3000", () => {
    expect(loadConfig({ DATABASE_URL }).PORT).toBe(3000);
  });

  it("reads the port from the environment as a number", () => {
    expect(loadConfig({ DATABASE_URL, PORT: "3100" }).PORT).toBe(3100);
  });

  it("defaults the log level to info and rejects an unknown one", () => {
    expect(loadConfig({ DATABASE_URL }).LOG_LEVEL).toBe("info");
    expect(() => loadConfig({ DATABASE_URL, LOG_LEVEL: "loud" })).toThrow();
  });

  it("rejects a port that is not a number", () => {
    expect(() => loadConfig({ DATABASE_URL, PORT: "abc" })).toThrow();
  });

  it("requires a database URL", () => {
    expect(() => loadConfig({})).toThrow();
  });
});
