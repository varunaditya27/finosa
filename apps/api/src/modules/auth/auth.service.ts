import { randomBytes } from "node:crypto";
import { DEFAULT_CATEGORIES } from "../../infrastructure/database/seed.ts";
import { Prisma, type PrismaClient } from "../../infrastructure/database/generated/client.ts";
import { hashPassword, verifyPassword } from "./password.ts";
import type { SessionService } from "./sessions.ts";

const UNIQUE_VIOLATION = "P2002";

// Checked against when the email is unknown, so that case takes as long as a wrong password.
const unknownUserHash = hashPassword(randomBytes(16).toString("hex"));

export interface AuthUser {
  id: string;
  email: string;
}

export interface SignedIn {
  token: string;
  expiresAt: Date;
  user: AuthUser;
}

export function createAuthService(db: PrismaClient, sessions: SessionService) {
  const signIn = async (user: AuthUser): Promise<SignedIn> => ({ ...(await sessions.create(user.id)), user });

  return {
    /** Null when the email is already registered. */
    async signup(email: string, password: string): Promise<SignedIn | null> {
      const passwordHash = await hashPassword(password);
      try {
        const user = await db.user.create({
          data: { email, passwordHash, categories: { create: DEFAULT_CATEGORIES } },
          select: { id: true, email: true },
        });
        return await signIn({ id: user.id, email: user.email! });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === UNIQUE_VIOLATION) return null;
        throw err;
      }
    },

    /** Null for a wrong password and for an unknown email alike. */
    async login(email: string, password: string): Promise<SignedIn | null> {
      const user = await db.user.findUnique({ where: { email } });
      const matches = await verifyPassword(password, user?.passwordHash ?? (await unknownUserHash));
      if (!user || !matches) return null;
      return signIn({ id: user.id, email: user.email! });
    },

    async profile(userId: string): Promise<AuthUser | null> {
      const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true } });
      return user?.email ? { id: user.id, email: user.email } : null;
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
