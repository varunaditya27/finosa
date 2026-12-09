import type { Logger } from "pino";
import type { OutboxRepository } from "./outbox.repository.ts";

export interface OutboxConfig {
  pollIntervalMs: number;
  leaseSeconds: number;
  maxAttempts: number;
  batchSize: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

// Placeholder values chosen for learning, not measured. Revisit with real backlog numbers (M6 metrics).
export const DEFAULT_OUTBOX_CONFIG: OutboxConfig = {
  pollIntervalMs: 1000,
  leaseSeconds: 30,
  maxAttempts: 5,
  batchSize: 10,
  baseDelayMs: 1000,
  maxDelayMs: 60_000,
};

export interface OutboxEvent {
  id: string;
  eventType: string;
  payload: unknown;
}

/** Thrown by a handler when retrying cannot help, such as a malformed event. The event is quarantined at once. */
export class PermanentFailure extends Error {
  override name = "PermanentFailure";
}

export type OutboxHandler = (event: OutboxEvent) => Promise<void>;

/** Capped exponential backoff. Half of it is fixed and half random, so retries of many events do not fire together. */
export function retryDelayMs(attempts: number, config: Pick<OutboxConfig, "baseDelayMs" | "maxDelayMs">, random: () => number): number {
  const delay = Math.min(config.maxDelayMs, config.baseDelayMs * 2 ** (attempts - 1));
  return delay / 2 + (delay / 2) * random();
}

export function createOutboxWorker(deps: {
  outbox: OutboxRepository;
  handlers: Record<string, OutboxHandler>;
  logger: Logger;
  config?: Partial<OutboxConfig>;
  random?: () => number;
}) {
  const { outbox, handlers, logger, random = Math.random } = deps;
  const config = { ...DEFAULT_OUTBOX_CONFIG, ...deps.config };

  async function process(event: { id: string; eventType: string; payload: unknown; attempts: number }): Promise<void> {
    if (event.attempts > config.maxAttempts) return outbox.quarantine(event.id, "too_many_attempts");
    const handler = handlers[event.eventType];
    if (!handler) return outbox.quarantine(event.id, "no_handler");
    try {
      await handler({ id: event.id, eventType: event.eventType, payload: event.payload });
      await outbox.markDelivered(event.id);
    } catch (err) {
      // Only the error's class name is stored and logged: its message could contain financial details.
      const errorCode = err instanceof Error ? err.name : "unknown";
      logger.warn({ eventId: event.id, eventType: event.eventType, attempts: event.attempts, errorCode }, "an outbox event failed");
      if (err instanceof PermanentFailure || event.attempts >= config.maxAttempts) await outbox.quarantine(event.id, errorCode);
      else await outbox.retryLater(event.id, retryDelayMs(event.attempts, config, random), errorCode);
    }
  }

  return {
    /** Claims one batch and handles it one event at a time. Returns how many events it claimed. */
    async runOnce(): Promise<number> {
      const claimed = await outbox.claim(config.batchSize, config.leaseSeconds);
      for (const event of claimed) await process(event);
      return claimed.length;
    },
  };
}
