/** Polling only chooses when to read again. It never changes a durable run status. */
export function boardPollDelay(
  runs: readonly { status: string; longRunning?: boolean; startedAt: string }[],
  routines: readonly { lastStatus: string | null; lastRunAt: string | null }[],
  checkedAtMs: number,
): 5000 | 60000 | null {
  let uncertain = false;
  const fresh = (stamp: string | null) => {
    const age = checkedAtMs - Date.parse(stamp ?? "");
    return Number.isFinite(age) && age >= 0 && age < 15 * 60_000;
  };
  for (const run of runs) if (run.status === "RUNNING") {
    if (!run.longRunning && fresh(run.startedAt)) return 5000;
    uncertain = true;
  }
  for (const routine of routines) if (routine.lastStatus === "RUNNING") {
    if (fresh(routine.lastRunAt)) return 5000;
    uncertain = true;
  }
  return uncertain ? 60000 : null;
}

/** At most one timer and one read. Hiding cancels the timer, and a foreground return
 * checks immediately. Unmount or a new cadence cannot restart an old loop. */
export function startBoardPolling(delay: number, env: {
  visible(): boolean;
  listen(cb: () => void): () => void;
  later(cb: () => void, wait: number): () => void;
  refresh(): Promise<unknown>;
}) {
  let closed = false, pending = false, stopTimer: (() => void) | null = null;
  const cancel = () => { stopTimer?.(); stopTimer = null; };
  const schedule = () => {
    cancel();
    if (!closed && !pending && env.visible()) stopTimer = env.later(tick, delay);
  };
  const tick = async () => {
    cancel();
    if (closed || pending || !env.visible()) return;
    pending = true;
    try { await env.refresh(); } finally { pending = false; schedule(); }
  };
  const unlisten = env.listen(() => { cancel(); if (env.visible()) void tick(); });
  schedule(); return () => { closed = true; unlisten(); cancel(); };
}
