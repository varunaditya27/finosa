import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(argon2);

// OWASP minimum for Argon2id: 19 MiB, 2 passes, 1 thread.
const MEMORY_KIB = 19456;
const PASSES = 2;
const PARALLELISM = 1;
const SALT_BYTES = 16;
const HASH_BYTES = 32;

const STORED = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

const encode = (bytes: Buffer) => bytes.toString("base64").replace(/=+$/, "");

function run(password: string, salt: Buffer, memory: number, passes: number, parallelism: number, length: number) {
  return derive("argon2id", { message: password, nonce: salt, memory, passes, parallelism, tagLength: length });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await run(password, salt, MEMORY_KIB, PASSES, PARALLELISM, HASH_BYTES);
  return `$argon2id$v=19$m=${MEMORY_KIB},t=${PASSES},p=${PARALLELISM}$${encode(salt)}$${encode(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const match = STORED.exec(stored);
  if (!match) return false;
  const [, m, t, p, saltText, hashText] = match;
  const salt = Buffer.from(saltText!, "base64");
  const expected = Buffer.from(hashText!, "base64");
  try {
    const actual = await run(password, salt, Number(m), Number(t), Number(p), expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    // A stored string with settings Node rejects (for example a salt under 8 bytes) cannot match.
    return false;
  }
}
