// In-process event bus between the commit path and the live hub
// (Module Map: server/live/event-bus.js). Delivery is synchronous and in
// publish order; a listener that throws never stops delivery to the others.
// @spec DATA-LIVE-005

/**
 * @param {{ onListenerError?: (error: unknown, event: unknown) => void }} [options]
 */
export function createEventBus({ onListenerError } = {}) {
  const listeners = new Set();

  /** Delivers `event` to every current subscriber. */
  function publish(event) {
    for (const listener of [...listeners]) {
      if (!listeners.has(listener)) continue;
      try {
        listener(event);
      } catch (error) {
        onListenerError?.(error, event);
      }
    }
  }

  /**
   * Adds a listener.
   * @param {(event: unknown) => void} listener
   * @returns {() => void} ends the subscription
   */
  function subscribe(listener) {
    if (typeof listener !== 'function') throw new TypeError('An event bus listener must be a function.');
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return { publish, subscribe };
}
