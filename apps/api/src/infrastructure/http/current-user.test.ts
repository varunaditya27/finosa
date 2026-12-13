import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { getCurrentUser, setCurrentUser } from "./current-user.ts";

const request = () => ({}) as IncomingMessage;

describe("current user", () => {
  it("returns the user stored for that request only", () => {
    const [a, b] = [request(), request()];
    setCurrentUser(a, "user-a");
    setCurrentUser(b, "user-b");
    expect(getCurrentUser(a)).toBe("user-a");
    expect(getCurrentUser(b)).toBe("user-b");
  });

  it("throws when nobody was signed in, instead of guessing a user", () => {
    expect(() => getCurrentUser(request())).toThrow();
  });
});
