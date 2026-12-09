import { EventEmitter } from "node:events";
import type { Logger } from "pino";

export interface EventBus {
  publish(eventType: string, event: unknown): void;
  subscribe<E>(eventType: string, listener: (event: E) => void | Promise<void>): void;
}

// In-process only: an event is lost if the process dies before listeners run. M6 replaces this with the outbox.
export function createEventBus(logger: Logger): EventBus {
  const emitter = new EventEmitter({ captureRejections: true });
  // captureRejections sends a rejected async listener here; without a handler Node would throw and exit.
  emitter.on("error", (error) => logger.error({ err: error }, "an event listener failed"));

  return {
    publish(eventType, event) {
      try {
        emitter.emit(eventType, event);
      } catch (error) {
        logger.error({ err: error, eventType }, "an event listener failed");
      }
    },
    subscribe(eventType, listener) {
      emitter.on(eventType, listener as (event: unknown) => void);
    },
  };
}
