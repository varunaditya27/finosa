import type { Server } from "node:http";

export function closeServer(server: Server, timeoutMs: number): Promise<"clean" | "forced"> {
  return new Promise((resolve) => {
    const deadline = setTimeout(() => {
      server.closeAllConnections();
      resolve("forced");
    }, timeoutMs);
    server.close(() => {
      clearTimeout(deadline);
      resolve("clean");
    });
  });
}
