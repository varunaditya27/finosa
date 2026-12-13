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

  it("leaves the ML service address unset unless given, and rejects one that is not a URL", () => {
    expect(loadConfig({ DATABASE_URL }).ML_SERVICE_URL).toBeUndefined();
    const ML_SHARED_SECRET = "s".repeat(32);
    expect(loadConfig({ DATABASE_URL, ML_SHARED_SECRET, ML_SERVICE_URL: "http://127.0.0.1:4320" }).ML_SERVICE_URL).toBe("http://127.0.0.1:4320");
    expect(() => loadConfig({ DATABASE_URL, ML_SHARED_SECRET, ML_SERVICE_URL: "not a url" })).toThrow();
  });

  it("leaves the Kafka addresses unset unless given, and rejects an empty value", () => {
    expect(loadConfig({ DATABASE_URL }).KAFKA_BROKERS).toBeUndefined();
    expect(loadConfig({ DATABASE_URL, KAFKA_BROKERS: "localhost:9092" }).KAFKA_BROKERS).toBe("localhost:9092");
    expect(() => loadConfig({ DATABASE_URL, KAFKA_BROKERS: "" })).toThrow();
  });

  it("uses finosa.events as the Kafka topic unless told otherwise, and rejects an empty name", () => {
    expect(loadConfig({ DATABASE_URL }).KAFKA_TOPIC).toBe("finosa.events");
    expect(loadConfig({ DATABASE_URL, KAFKA_TOPIC: "finosa.drill" }).KAFKA_TOPIC).toBe("finosa.drill");
    expect(() => loadConfig({ DATABASE_URL, KAFKA_TOPIC: "" })).toThrow();
  });

  it("trusts no proxy unless told how many, and rejects a bad count", () => {
    expect(loadConfig({ DATABASE_URL }).TRUSTED_PROXY_HOPS).toBe(0);
    expect(loadConfig({ DATABASE_URL, TRUSTED_PROXY_HOPS: "2" }).TRUSTED_PROXY_HOPS).toBe(2);
    expect(() => loadConfig({ DATABASE_URL, TRUSTED_PROXY_HOPS: "-1" })).toThrow();
    expect(() => loadConfig({ DATABASE_URL, TRUSTED_PROXY_HOPS: "many" })).toThrow();
  });

  it("allows no web page unless told, and accepts only plain origins", () => {
    expect(loadConfig({ DATABASE_URL }).ALLOWED_ORIGINS).toEqual([]);
    expect(loadConfig({ DATABASE_URL, ALLOWED_ORIGINS: " https://a.example.com, http://localhost:8081 " }).ALLOWED_ORIGINS).toEqual([
      "https://a.example.com",
      "http://localhost:8081",
    ]);
    for (const bad of ["*", "a.example.com", "https://a.example.com/", "https://a.example.com/app"]) {
      expect(() => loadConfig({ DATABASE_URL, ALLOWED_ORIGINS: bad })).toThrow();
    }
  });

  it("needs a long shared secret whenever the ML service address is set", () => {
    const secret = "s".repeat(32);
    const url = "http://127.0.0.1:4320";
    expect(loadConfig({ DATABASE_URL, ML_SERVICE_URL: url, ML_SHARED_SECRET: secret }).ML_SHARED_SECRET).toBe(secret);
    expect(() => loadConfig({ DATABASE_URL, ML_SERVICE_URL: url })).toThrow(/ML_SHARED_SECRET/);
    expect(() => loadConfig({ DATABASE_URL, ML_SERVICE_URL: url, ML_SHARED_SECRET: "short" })).toThrow();
    expect(loadConfig({ DATABASE_URL }).ML_SHARED_SECRET).toBeUndefined();
  });
});
