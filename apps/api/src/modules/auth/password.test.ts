import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "./password.ts";

describe("password hashing", () => {
  it("accepts the right password and rejects a wrong one", async () => {
    const stored = await hashPassword("correct horse battery");
    expect(await verifyPassword("correct horse battery", stored)).toBe(true);
    expect(await verifyPassword("correct horse batterz", stored)).toBe(false);
  });

  it("gives the same password a different result each time", async () => {
    const [a, b] = await Promise.all([hashPassword("same password 1"), hashPassword("same password 1")]);
    expect(a).not.toBe(b);
  });

  it("writes the algorithm and settings into the stored string", async () => {
    expect(await hashPassword("any password here")).toMatch(
      /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/,
    );
  });

  it("rejects a stored value it cannot read instead of throwing", async () => {
    for (const bad of ["", "plaintext", "$argon2id$v=19$m=x,t=2,p=1$abc$def", "$bcrypt$10$abc$def"]) {
      expect(await verifyPassword("whatever", bad)).toBe(false);
    }
  });
});
