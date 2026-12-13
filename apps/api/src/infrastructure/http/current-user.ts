import type { IncomingMessage } from "node:http";

const users = new WeakMap<IncomingMessage, string>();

export function setCurrentUser(req: IncomingMessage, userId: string): void {
  users.set(req, userId);
}

/** The signed-in user. Throws on a public route, where nobody has signed in. */
export function getCurrentUser(req: IncomingMessage): string {
  const userId = users.get(req);
  if (!userId) throw new Error("getCurrentUser was called on a request that was not authenticated");
  return userId;
}
