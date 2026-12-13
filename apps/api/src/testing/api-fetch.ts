import type { PrismaClient } from "../infrastructure/database/generated/client.ts";
import { DEV_USER_ID } from "../infrastructure/database/seed.ts";
import { createSessionService } from "../modules/auth/sessions.ts";

let token: string | undefined;

/** Call after seeding: it starts a session for the seeded user, and `apiFetch` sends it. */
export async function signInDevUser(db: PrismaClient): Promise<void> {
  token = (await createSessionService(db).create(DEV_USER_ID)).token;
}

export const apiFetch: typeof fetch = (input, init = {}) => {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  return fetch(input, { ...init, headers });
};
