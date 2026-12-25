import { setTimeout as delay } from "node:timers/promises";
import type { Timers } from "./worker.ts";

export const QUEUE_HEARTBEAT_INTERVAL_MS = 15_000;
const real: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) };

/**
 * The consumer's heartbeat is independent of poll/job duration. Serialize writes so a slow DB
 * cannot pile up heartbeat requests. A graceful stop drains the last heartbeat write before
 * retiring only this worker's row; an unexpected failure leaves the last observation to go stale.
 */
export function createQueueHeartbeat(
  write: () => Promise<void>,
  retireOwn: () => Promise<void>,
  timers: Timers = real,
  log: (message: string) => void = message => console.error(message),
) {
  let started = false;
  let stopped = false;
  let handle: unknown;
  let active: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;

  const run = async (initial: boolean) => {
    if (stopped) return;
    const work = Promise.resolve().then(() => { if (!stopped) return write(); });
    active = work;
    let succeeded = false;
    try {
      await work;
      succeeded = true;
    } catch (error) {
      if (initial) throw error;
      log("Queue worker heartbeat write failed; freshness may degrade.");
    } finally {
      if (active === work) active = undefined;
      if (!stopped && (!initial || succeeded)) {
        handle = timers.set(() => {
          handle = undefined;
          void run(false);
        }, QUEUE_HEARTBEAT_INTERVAL_MS);
      }
    }
  };

  return {
    start: async () => {
      if (started || stopped) return;
      started = true;
      await run(true);
    },
    stop: (graceful: boolean) => {
      if (stopping) return stopping;
      stopped = true;
      if (handle !== undefined) { timers.clear(handle); handle = undefined; }
      stopping = (async () => {
        await active?.catch(() => {});
        if (graceful && started) {
          try { await retireOwn(); }
          catch { log("Queue worker heartbeat retirement failed; its last observation will go stale."); }
        }
      })();
      return stopping;
    },
  };
}

/** Stop signals wake idle consumers immediately; an already claimed job can still drain normally. */
export async function waitForQueuePoll(ms: number, signal: AbortSignal): Promise<void> {
  try { await delay(ms, undefined, { signal }); }
  catch (error) { if (!signal.aborted) throw error; }
}
