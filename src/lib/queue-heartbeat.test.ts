import { test } from "node:test";
import assert from "node:assert/strict";
import { createQueueHeartbeat, QUEUE_HEARTBEAT_INTERVAL_MS, waitForQueuePoll } from "./queue-heartbeat.ts";
import { WORKER_STALE_MS } from "./jobs.ts";
import type { Timers } from "./worker.ts";

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
function fakeClock() {
  let seq = 0;
  let now = 0;
  const pending = new Map<number, { fn: () => void; due: number }>();
  const timers: Timers = {
    set: (fn, ms) => { const id = ++seq; pending.set(id, { fn, due: now + ms }); return id; },
    clear: handle => { pending.delete(handle as number); },
  };
  const advance = async (ms: number) => {
    now += ms;
    const due = [...pending].filter(([, timer]) => timer.due <= now);
    for (const [id, timer] of due) { pending.delete(id); timer.fn(); }
    await flush();
  };
  return { timers, pending, advance, now: () => now };
}

test("heartbeat stays fresh during a long-running job or slow poll without another consumer tick", async () => {
  const c = fakeClock();
  assert.ok(QUEUE_HEARTBEAT_INTERVAL_MS < WORKER_STALE_MS);
  let last = -1;
  let writes = 0;
  let retired = 0;
  const monitor = createQueueHeartbeat(async () => { last = c.now(); writes++; }, async () => { retired++; }, c.timers);
  await monitor.start();
  assert.equal(last, 0);
  for (let i = 0; i < 12; i++) {
    await c.advance(QUEUE_HEARTBEAT_INTERVAL_MS);
    assert.equal(last, c.now());
    assert.equal(c.pending.size, 1);
  }
  assert.ok(c.now() > WORKER_STALE_MS);
  assert.equal(writes, 13);
  await monitor.stop(true);
  assert.equal(retired, 1);
  await c.advance(QUEUE_HEARTBEAT_INTERVAL_MS * 2);
  assert.equal(writes, 13);
});

test("slow heartbeat is single-flight and graceful stop waits for it before retiring, exactly once", async () => {
  const c = fakeClock();
  let release!: () => void;
  const order: string[] = [];
  let writes = 0;
  const monitor = createQueueHeartbeat(async () => {
    writes++;
    order.push("write-start");
    if (writes === 2) await new Promise<void>(resolve => { release = resolve; });
    order.push("write-end");
  }, async () => { order.push("retire"); }, c.timers);
  await monitor.start();
  await c.advance(QUEUE_HEARTBEAT_INTERVAL_MS);
  await c.advance(QUEUE_HEARTBEAT_INTERVAL_MS * 5);
  assert.equal(writes, 2);
  assert.equal(c.pending.size, 0);
  const stopped = monitor.stop(true);
  assert.equal(monitor.stop(true), stopped);
  await flush();
  assert.equal(order.includes("retire"), false);
  release();
  await stopped;
  assert.deepEqual(order, ["write-start", "write-end", "write-start", "write-end", "retire"]);
  await c.advance(QUEUE_HEARTBEAT_INTERVAL_MS * 5);
  assert.equal(writes, 2);
});

test("periodic failures are redacted and retried; unexpected stop leaves last evidence untouched", async () => {
  const c = fakeClock();
  let calls = 0;
  let retired = 0;
  const logs: string[] = [];
  const monitor = createQueueHeartbeat(async () => {
    calls++;
    if (calls === 2) throw new Error("do not log this fixture");
  }, async () => { retired++; }, c.timers, m => logs.push(m));
  await monitor.start();
  await c.advance(QUEUE_HEARTBEAT_INTERVAL_MS);
  assert.equal(calls, 2);
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0], /fixture/);
  await c.advance(QUEUE_HEARTBEAT_INTERVAL_MS);
  assert.equal(calls, 3);
  await monitor.stop(false);
  assert.equal(retired, 0);
  await c.advance(QUEUE_HEARTBEAT_INTERVAL_MS);
  assert.equal(calls, 3);
});

test("failed initial heartbeat blocks start and arms no periodic work", async () => {
  const c = fakeClock();
  let retired = 0;
  const monitor = createQueueHeartbeat(async () => { throw new Error("fixture"); }, async () => { retired++; }, c.timers);
  await assert.rejects(monitor.start());
  assert.equal(c.pending.size, 0);
  await monitor.stop(false);
  assert.equal(retired, 0);
});

test("an aborted idle poll returns without waiting the long configured interval", async () => {
  const controller = new AbortController();
  const pending = waitForQueuePoll(60_000, controller.signal);
  controller.abort();
  await pending;
  await waitForQueuePoll(60_000, controller.signal);
});
