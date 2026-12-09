import { EventEmitter } from "node:events";
import type { Logger } from "pino";

export interface EventBus {
  publish(eventType: string, event: unknown): void;
  subscribe<E>(eventType: string, listener: (event: E) => void | Promise<void>): void;
}

// In-process only: an event is lost if the process dies before listeners run. M6 replaces this with the outbox.
export function createEventBus(logger: Logger): EventBus {
  const emitter = new EventEmitter();
  const failed = (err: unknown, eventType: string) => logger.error({ err, eventType }, "an event listener failed");

  return {
    publish: (eventType, event) => void emitter.emit(eventType, event),
    subscribe(eventType, listener) {
      // Each listener is guarded on its own: emit() stops at the first throw, which would starve later listeners.
      emitter.on(eventType, (event: unknown) => {
        try {
          void Promise.resolve(listener(event as never)).catch((err) => failed(err, eventType));
        } catch (err) {
          failed(err, eventType);
        }
      });
    },
  };
}
