/**
 * Create a single-flight runner for asynchronous work.
 *
 * While a task is pending, concurrent callers receive the same promise and
 * the task is invoked only once. The task itself runs synchronously before
 * this function returns; this matters for browser operations that need a user
 * activation (for example, resuming an AudioContext or requesting a mic).
 * After either fulfillment or rejection, the next call starts a fresh task.
 */
export function createSingleFlight() {
  /** @type {Promise<unknown> | null} */
  let inFlight = null;

  /** @param {() => unknown | Promise<unknown>} task */
  return function run(task) {
    if (typeof task !== "function") throw new TypeError("Single-flight task must be a function");
    if (inFlight) return inFlight;

    /** @type {(value: unknown) => void} */
    let resolveResult;
    /** @type {(reason: unknown) => void} */
    let rejectResult;
    const result = new Promise((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });

    // Reserve the slot before invoking task: task may synchronously trigger
    // events or re-enter the caller before reaching its first await.
    inFlight = result;
    const settle = (fulfilled, value) => {
      if (inFlight === result) inFlight = null;
      if (fulfilled) resolveResult(value);
      else rejectResult(value);
    };

    try {
      Promise.resolve(task()).then(
        value => settle(true, value),
        error => settle(false, error),
      );
    } catch (error) {
      settle(false, error);
    }

    return result;
  };
}
