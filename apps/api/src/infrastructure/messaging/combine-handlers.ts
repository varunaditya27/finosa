import type { OutboxHandler } from "./outbox.worker.ts";

/**
 * Lets several consumers listen to the same event type, because the worker holds one handler per type. Each consumer
 * records its own inbox row, so after a failure a retry reruns only the consumers that had not finished.
 * shortcut: a stuck consumer holds the event back from the others; separate progress per consumer is the M8 topic.
 */
export function combineHandlers(...sets: Record<string, OutboxHandler>[]): Record<string, OutboxHandler> {
  const byType = new Map<string, OutboxHandler[]>();
  for (const set of sets) {
    for (const [type, handler] of Object.entries(set)) byType.set(type, [...(byType.get(type) ?? []), handler]);
  }
  return Object.fromEntries(
    [...byType].map(([type, list]) => [
      type,
      async (event) => {
        for (const handler of list) await handler(event);
      },
    ]),
  ) as Record<string, OutboxHandler>;
}
