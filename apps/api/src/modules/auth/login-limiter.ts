import { createHash } from "node:crypto";
import type { PrismaClient } from "../../infrastructure/database/generated/client.ts";

const MINUTE_MS = 60 * 1000;

// Placeholders to tighten once the app is hosted; see doc 06 section 8.
const EMAIL_LIMIT = { tries: 5, windowMs: 2 * MINUTE_MS };
const ADDRESS_LIMIT = { tries: 20, windowMs: 5 * MINUTE_MS };

// Only a hash is kept, so the table is not a list of people's email addresses.
const hashEmail = (email: string) => createHash("sha256").update(email).digest();

export function createLoginLimiter(db: PrismaClient) {
  /**
   * Seconds until the oldest counted try leaves the window and one more is allowed; 0 when the limit is not exceeded.
   * The caller's own try is already in the table, so more than `tries` rows means it is over.
   */
  async function wait(where: { emailHash: Uint8Array<ArrayBuffer> } | { address: string }, limit: typeof EMAIL_LIMIT) {
    const now = Date.now();
    const recent = await db.loginAttempt.findMany({
      where: { ...where, createdAt: { gt: new Date(now - limit.windowMs) } },
      orderBy: { createdAt: "asc" },
      take: limit.tries + 1,
      select: { createdAt: true },
    });
    if (recent.length <= limit.tries) return 0;
    return Math.max(1, Math.ceil((recent[0]!.createdAt.getTime() + limit.windowMs - now) / 1000));
  }

  return {
    /**
     * Records a try before any password is checked, then counts. Writing first means a burst of simultaneous requests
     * cannot all pass the count before any of them is recorded. A blocked try is removed again, so blocked requests
     * do not extend a lock. A try that succeeds can be removed with `forgive`; a sign-up keeps its row.
     */
    async begin(email: string, address: string): Promise<{ retryAfter: number; forgive: () => Promise<void> }> {
      const { id } = await db.loginAttempt.create({ data: { emailHash: hashEmail(email), address }, select: { id: true } });
      const forgive = async () => void (await db.loginAttempt.deleteMany({ where: { id } }));
      const waits = await Promise.all([wait({ emailHash: hashEmail(email) }, EMAIL_LIMIT), wait({ address }, ADDRESS_LIMIT)]);
      const retryAfter = Math.max(...waits);
      if (retryAfter > 0) await forgive();
      return { retryAfter, forgive };
    },
  };
}

export type LoginLimiter = ReturnType<typeof createLoginLimiter>;
