import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import type { Logger } from "pino";

export interface OutboxListener {
  start(): void;
  stop(): Promise<void>;
  /** Resolves once the first LISTEN succeeded. */
  ready(): Promise<void>;
  /** Resolves when a signal arrives, the timeout passes or the abort signal fires, whichever is first. */
  wait(ms: number, abort: AbortSignal): Promise<void>;
}

/**
 * Hears the database's "outbox rows were committed" signal on a connection of its own, so the worker can wake at once
 * instead of waiting out its poll. The signal is only a hint and can be missed (see ADR 0005): the table stays the
 * source of truth and the worker still polls. The connection never opens a transaction, because a listening session
 * in a long transaction stops PostgreSQL cleaning up its notification queue.
 */
export function createOutboxListener(options: {
  connectionString: string;
  logger: Logger;
  channel?: string;
  applicationName?: string;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}): OutboxListener {
  const { connectionString, logger, channel = "outbox", applicationName = "finosa-outbox-listener", reconnectBaseMs = 1000, reconnectMaxMs = 30_000 } = options;
  if (!/^[a-z_]+$/.test(channel)) throw new Error("the channel name must be lowercase letters and underscores");

  const stopping = new AbortController();
  const waiters = new Set<() => void>();
  let signalled = false;
  let client: pg.Client | undefined;
  let loop: Promise<void> | undefined;
  let markReady!: () => void;
  const readyPromise = new Promise<void>((resolve) => (markReady = resolve));

  const signal = () => {
    signalled = true;
    for (const wake of [...waiters]) wake();
  };

  async function connectLoop(): Promise<void> {
    let delay = reconnectBaseMs;
    while (!stopping.signal.aborted) {
      const c = new pg.Client({ connectionString, application_name: applicationName, keepAlive: true });
      client = c;
      const lost = new Promise<void>((resolve) => {
        c.on("error", (err) => {
          logger.warn({ err }, "the outbox listener connection failed");
          resolve();
        });
        c.on("end", () => resolve());
      });
      try {
        await c.connect();
        c.on("notification", signal);
        await c.query(`LISTEN ${channel}`);
        delay = reconnectBaseMs;
        logger.info("listening for outbox signals");
        // Read the table now: a signal sent while we were not listening is gone (PostgreSQL docs, LISTEN).
        signal();
        markReady();
        await lost;
      } catch (err) {
        logger.warn({ err }, "the outbox listener could not connect");
      } finally {
        c.removeAllListeners("notification");
        await Promise.race([c.end().catch(() => {}), sleep(1000)]);
      }
      if (stopping.signal.aborted) break;
      logger.warn({ retryInMs: delay }, "the outbox listener is disconnected, so the poll alone is waking the worker");
      await sleep(delay, undefined, { signal: stopping.signal }).catch(() => {});
      delay = Math.min(delay * 2, reconnectMaxMs);
    }
  }

  return {
    start() {
      loop ??= connectLoop();
    },
    async stop() {
      stopping.abort();
      for (const wake of [...waiters]) wake();
      await client?.end().catch(() => {});
      await loop;
    },
    ready: () => readyPromise,
    wait(ms, abort) {
      if (signalled) {
        signalled = false;
        return Promise.resolve();
      }
      if (abort.aborted) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          waiters.delete(wake);
          abort.removeEventListener("abort", finish);
          resolve();
        };
        const wake = () => {
          signalled = false;
          finish();
        };
        const timer = setTimeout(finish, ms);
        waiters.add(wake);
        abort.addEventListener("abort", finish, { once: true });
      });
    },
  };
}
