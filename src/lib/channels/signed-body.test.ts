import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_SIGNED_WEBHOOK_BYTES, parseSignedJsonObject, readSignedBody } from "./signed-body.ts";

const encoder = new TextEncoder();

test("signed JSON retains every wire byte across chunk boundaries, including UTF-8 and BOM", async () => {
  const original = encoder.encode('\uFEFF { "team_id":"T1", "text":"é😀" } \n');
  for (const announced of [false, true]) {
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        for (const value of original) controller.enqueue(new Uint8Array([value]));
        controller.close();
      },
    });
    const headers = new Headers(announced ? { "content-length": String(original.length) } : {});
    const result = await readSignedBody({ body, headers }, original.length);
    assert.ok(result.ok);
    assert.deepEqual(result.bytes, original);
    assert.deepEqual(parseSignedJsonObject(result.bytes), { team_id: "T1", text: "é😀" });
  }
});

test("declared invalid or excessive lengths refuse before reading and cancel the body", async () => {
  for (const [length, status] of [["invalid", 400], ["-1", 400], ["1e3", 400], ["", 400], ["65", 413], ["9999999999999999999999", 413]] as const) {
    let cancelled = false, pulls = 0;
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) { pulls++; controller.enqueue(new Uint8Array(8)); },
      cancel() { cancelled = true; },
    });
    const result = await readSignedBody({ body, headers: new Headers({ "content-length": length }) }, 64);
    assert.deepEqual(result, { ok: false, status });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(cancelled);
    assert.ok(pulls <= 1);
  }
});

test("over-limit actual streamed bytes stop consumption without awaiting sender cancellation", { timeout: 5000 }, async () => {
  let cancelled = false, pulls = 0;
  let finish = () => {};
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) { pulls++; controller.enqueue(new Uint8Array(8)); },
    cancel() { cancelled = true; return pending; },
  });
  try {
    assert.deepEqual(await readSignedBody({ body, headers: new Headers() }, 16), { ok: false, status: 413 });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(cancelled);
    assert.ok(pulls <= 4);
    assert.equal(body.locked, false);
  } finally {
    finish();
  }
});

test("mismatched Content-Length fails and the exactly allowed byte boundary succeeds", async () => {
  const payload = encoder.encode("{}");
  for (const length of ["1", "3"]) {
    assert.deepEqual(await readSignedBody({ body: new Response(payload).body, headers: new Headers({ "content-length": length }) }, 10), { ok: false, status: 400 });
  }
  const maximum = new Uint8Array(MAX_SIGNED_WEBHOOK_BYTES);
  maximum[0] = 23; maximum[maximum.length - 1] = 254;
  const admitted = await readSignedBody({ body: new Response(maximum).body, headers: new Headers({ "content-length": String(maximum.length) }) });
  assert.ok(admitted.ok);
  assert.deepEqual(admitted.bytes, maximum);
  assert.deepEqual(await readSignedBody({ body: new Response(maximum).body, headers: new Headers() }, maximum.length - 1), { ok: false, status: 413 });
});

test("invalid UTF-8 and malformed or non-object JSON are generic parse failures", () => {
  for (const raw of ["null", "[]", "1", "true", '"text"', "", "{"]) assert.equal(parseSignedJsonObject(encoder.encode(raw)), null);
  assert.equal(parseSignedJsonObject(new Uint8Array([0x7b, 0xff, 0x7d])), null);
  assert.deepEqual(parseSignedJsonObject(encoder.encode("{}")), {});
});
