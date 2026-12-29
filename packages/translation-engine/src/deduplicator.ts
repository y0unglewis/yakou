import { toAbortError } from './errors.js';

interface InflightEntry<T> {
  promise: Promise<T>;
  subscribers: number;
  controller: AbortController;
}

/**
 * Coalesces concurrent identical requests into a single underlying execution.
 * Individual callers can abort their own wait without breaking sibling subscribers;
 * the underlying execution is aborted only when the last subscriber cancels.
 */
export class RequestDeduplicator {
  private readonly inflight = new Map<string, InflightEntry<unknown>>();
  private coalescedCount = 0;

  get size(): number {
    return this.inflight.size;
  }

  get coalesced(): number {
    return this.coalescedCount;
  }

  run<T>(
    key: string,
    executor: (signal: AbortSignal) => Promise<T>,
    callerSignal?: AbortSignal,
  ): Promise<T> {
    if (callerSignal?.aborted) {
      return Promise.reject(toAbortError());
    }

    let entry = this.inflight.get(key) as InflightEntry<T> | undefined;
    if (entry) {
      this.coalescedCount += 1;
      entry.subscribers += 1;
    } else {
      const controller = new AbortController();
      const promise = executor(controller.signal).finally(() => {
        this.inflight.delete(key);
      });
      entry = { promise, subscribers: 1, controller };
      this.inflight.set(key, entry as InflightEntry<unknown>);
    }

    const active = entry;
    if (!callerSignal) {
      return active.promise.finally(() => {
        active.subscribers = Math.max(0, active.subscribers - 1);
      });
    }

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        callerSignal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        active.subscribers = Math.max(0, active.subscribers - 1);
        if (active.subscribers === 0) {
          active.controller.abort();
        }
        reject(toAbortError());
      };

      callerSignal.addEventListener('abort', onAbort, { once: true });
      active.promise.then(
        (val) => {
          if (settled) return;
          settled = true;
          cleanup();
          active.subscribers = Math.max(0, active.subscribers - 1);
          resolve(val);
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          active.subscribers = Math.max(0, active.subscribers - 1);
          reject(err);
        },
      );
    });
  }
}
