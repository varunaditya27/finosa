import type { QueryClient } from "@tanstack/react-query";
import { clearToken } from "./session";

/** The cache holds the last person's accounts and transactions, so it is emptied before the next person can sign in. */
export async function endSession(queryClient: QueryClient): Promise<void> {
  await clearToken();
  queryClient.clear();
}
