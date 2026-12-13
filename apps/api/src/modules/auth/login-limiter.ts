import { createHash } from "node:crypto";
import type { PrismaClient } from "../../infrastructure/database/generated/client.ts";

const MINUTE_MS = 60 * 1000;

// Placeholders to tighten once the app is hosted; see doc 06 section 8.
const EMAIL_LIMIT = { tries: 5, windowMs: 2 * MINUTE_MS };
const ADDRESS_LIMIT = { tries: 20, windowMs: 5 * MINUTE_MS };

// Only a hash is kept, so the table is not a list of people's email addresses.
const hashEmail = (email: string) => createHash("sha256").update(email).digest();

export function createLoginLimiter(db: PrismaClient) {
  /** Seconds until the oldest counted failure leaves the window and one more try is allowed; 0 when not over. */
  async function wait(where: { emailHash: Uint8Array<ArrayBuffer> } | { address: string }, limit: typeof EMAIL_LIMIT) {
    const now = Date.now();
    const recent = await db.loginAttempt.findMany({
      where: { ...where, createdAt: { gt: new Date(now - limit.windowMs) } },
      orderBy: { createdAt: "asc" },
      take: limit.tries,
      select: { createdAt: true },
    });
    if (recent.length < limit.tries) return 0;
    return Math.max(1, Math.ceil((recent[0]!.createdAt.getTime() + limit.windowMs - now) / 1000));
  }

  return {
    /** Seconds the caller must wait, or 0 when the try may go ahead. */
    async retryAfter(email: string, address: string): Promise<number> {
      const waits = await Promise.all([
        wait({ emailHash: hashEmail(email) }, EMAIL_LIMIT),
        wait({ address }, ADDRESS_LIMIT),
      ]);
      return Math.max(...waits);
    },

    async recordFailure(email: string, address: string): Promise<void> {
      await db.loginAttempt.create({ data: { emailHash: hashEmail(email), address } });
    },
  };
}

export type LoginLimiter = ReturnType<typeof createLoginLimiter>;
