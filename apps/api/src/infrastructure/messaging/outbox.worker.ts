import { setTimeout as sleep } from "node:timers/promises";
import type { Logger } from "pino";
import type { OutboxRepository } from "./outbox.repository.ts";

export interface OutboxConfig {
  pollIntervalMs: number;
  leaseSeconds: number;
  maxAttempts: number;
  batchSize: number;
  baseDelayMs: number;
  maxDelayMs: number;
  retentionDays: number;
  pruneIntervalMs: number;
  backlogIntervalMs: number;
}

// Starting values, checked only on a local database (doc 05, section 15). Revisit with real traffic and network latency.
export const DEFAULT_OUTBOX_CONFIG: OutboxConfig = {
  pollIntervalMs: 1000,
  leaseSeconds: 30,
  maxAttempts: 5,
  batchSize: 10,
  baseDelayMs: 1000,
  maxDelayMs: 60_000,
  retentionDays: 7,
  pruneIntervalMs: 3_600_000,
  backlogIntervalMs: 60_000,
};

// Past this share of the lease the worker stops starting events from a batch, so none of them is claimed twice.
const LEASE_BUDGET = 0.8;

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
  /** What the loop does while idle. By default it just sleeps for the poll interval; a listener can cut it short. */
  idleWait?: (ms: number, abort: AbortSignal) => Promise<void>;
}) {
  const { outbox, handlers, logger, random = Math.random } = deps;
  const idleWait = deps.idleWait ?? ((ms, abort) => sleep(ms, undefined, { signal: abort }).catch(() => {}));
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

  /** Claims one batch and handles it one event at a time. Returns how many events it claimed. */
  async function runOnce(): Promise<number> {
    const claimed = await outbox.claim(config.batchSize, config.leaseSeconds);
    if (claimed.length > 0) logger.debug({ claimed: claimed.length }, "claimed a batch");
    const deadline = Date.now() + config.leaseSeconds * 1000 * LEASE_BUDGET;
    for (const [i, event] of claimed.entries()) {
      if (i > 0 && Date.now() > deadline) {
        await outbox.release(claimed.slice(i).map((e) => e.id));
        break;
      }
      await process(event);
    }
    return claimed.length;
  }

  return {
    runOnce,

    /** Polls until the signal aborts. It finishes the batch it is working on first, so no event is cut off. */
    async run(signal: AbortSignal): Promise<void> {
      let lastPrune = 0;
      let lastBacklog = 0;
      while (!signal.aborted) {
        if (Date.now() - lastBacklog >= config.backlogIntervalMs) {
          lastBacklog = Date.now();
          await outbox.backlog().then(
            (backlog) => {
              // Past half full is where PostgreSQL itself starts warning; a full queue would fail commits that send a signal.
              const level = backlog.quarantined > 0 || backlog.notificationQueueUsage > 0.5 ? "warn" : "info";
              logger[level](backlog, "outbox backlog");
            },
            (err) => logger.error({ err }, "reading the backlog failed"),
          );
        }
        if (Date.now() - lastPrune >= config.pruneIntervalMs) {
          lastPrune = Date.now();
          await outbox.prune(config.retentionDays).then(
            (removed) => removed.outbox + removed.inbox > 0 && logger.info(removed, "pruned old rows"),
            (err) => logger.error({ err }, "pruning failed"),
          );
        }
        let claimed = 0;
        try {
          claimed = await runOnce();
        } catch (err) {
          // shortcut: retries at the poll interval with no growing wait, add backoff if the database flaps.
          logger.error({ err }, "the outbox loop failed, trying again");
        }
        // A full batch means more is probably waiting, so only sleep when idle or after an error.
        if (claimed === 0) await idleWait(config.pollIntervalMs, signal);
      }
    },
  };
}
