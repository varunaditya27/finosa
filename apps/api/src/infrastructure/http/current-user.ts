import type { IncomingMessage } from "node:http";
import { DEV_USER_ID } from "../database/seed.ts";

// shortcut: every request is the one seeded user, replace with real login before any real data.
export function getCurrentUser(_req: IncomingMessage): string {
  return DEV_USER_ID;
}
