import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "../../infrastructure/database/generated/client.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const IDLE_LIMIT_MS = 30 * DAY_MS;
const ABSOLUTE_LIMIT_MS = 90 * DAY_MS;
// Writing on every request would be wasted work when the idle limit is 30 days.
const RENEW_AFTER_MS = DAY_MS;

// A fast hash is enough here: the token is 256 random bits, so it cannot be guessed from its hash.
const hashToken = (token: string) => createHash("sha256").update(token).digest();

export function createSessionService(db: PrismaClient) {
  return {
    async create(userId: string) {
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + ABSOLUTE_LIMIT_MS);
      await db.session.create({ data: { userId, tokenHash: hashToken(token), expiresAt } });
      return { token, expiresAt };
    },

    /** The user id for a live token, or null when the token is unknown or expired. */
    async resolve(token: string): Promise<string | null> {
      if (!token) return null;
      const tokenHash = hashToken(token);
      const session = await db.session.findUnique({ where: { tokenHash } });
      if (!session) return null;

      const now = Date.now();
      const idleFor = now - session.lastUsedAt.getTime();
      if (session.expiresAt.getTime() <= now || idleFor > IDLE_LIMIT_MS) {
        await db.session.deleteMany({ where: { tokenHash } });
        return null;
      }
      if (idleFor >= RENEW_AFTER_MS) {
        await db.session.updateMany({ where: { tokenHash }, data: { lastUsedAt: new Date(now) } });
      }
      return session.userId;
    },

    async revoke(token: string): Promise<void> {
      await db.session.deleteMany({ where: { tokenHash: hashToken(token) } });
    },
  };
}

export type SessionService = ReturnType<typeof createSessionService>;
