import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_AUDIO_BODY_BYTES, MAX_AUDIO_BYTES, MAX_UPLOAD_BODY_BYTES, MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_FILES, readBoundedMultipart } from "./multipart-body.ts";

const MiB = 1024 * 1024;
const formType = "multipart/form-data; boundary=fixture";
function repeatedStream(chunkSize: number) {
  let produced = 0, cancelled = false;
  const chunk = new Uint8Array(chunkSize);
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) { produced++; controller.enqueue(chunk); },
    cancel() { cancelled = true; },
  });
  return { body, produced: () => produced, cancelled: () => cancelled };
}

test("announced invalid or excessive lengths are refused without draining the body", async () => {
  for (const [length, status] of [["bad", 400], ["-1", 400], ["1e6", 400], ["", 400], ["65", 413], ["999999999999999999999", 413]] as const) {
    const stream = repeatedStream(8);
    const res = await readBoundedMultipart({ body: stream.body, headers: new Headers({ "content-type": formType, "content-length": length }) }, 64);
    assert.deepEqual(res, { ok: false, status });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(stream.cancelled(), true);
    assert.ok(stream.produced() <= 1);
  }
});

test("undisclosed actual bytes are capped and the source is cancelled", async () => {
  const stream = repeatedStream(8);
  const res = await readBoundedMultipart({ body: stream.body, headers: new Headers({ "content-type": formType }) }, 16);
  assert.deepEqual(res, { ok: false, status: 413 });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(stream.cancelled(), true);
  assert.ok(stream.produced() <= 5, "bounded transform only prefetches a small number of chunks");
});

test("refusal does not await a sender's cancellation completion", { timeout: 5000 }, async () => {
  let finish = () => {};
  let cancelled = false;
  const cancellation = new Promise<void>(resolve => { finish = resolve; });
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) { controller.enqueue(new Uint8Array(8)); },
    cancel() { cancelled = true; return cancellation; },
  });
  try {
    const result = await readBoundedMultipart({ body, headers: new Headers({ "content-type": formType }) }, 16);
    assert.deepEqual(result, { ok: false, status: 413 });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(cancelled, true);
  } finally {
    finish();
  }
});

test("underdeclared request length does not authorize excess body bytes", async () => {
  const stream = repeatedStream(8);
  const res = await readBoundedMultipart({ body: stream.body, headers: new Headers({ "content-type": formType, "content-length": "9" }) }, 100);
  assert.deepEqual(res, { ok: false, status: 400 });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(stream.cancelled(), true);
});

test("valid multipart at the exact byte boundary parses without altering binary contents", async () => {
  const original = new Uint8Array([0, 1, 2, 255, 128, 13, 10]);
  const data = new FormData();
  data.append("files", new File([original], "fixture.png", { type: "image/png" }));
  const serialized = new Request("https://fixture.invalid", { method: "POST", body: data });
  const bytes = new Uint8Array(await serialized.arrayBuffer());
  const type = serialized.headers.get("content-type")!;
  // Emulate binary bytes delivered in small chunks; neither a fetch nor a real upload is performed.
  for (const lengthHeader of [null, String(bytes.length)]) {
    const headers = new Headers({ "content-type": type, ...(lengthHeader === null ? {} : { "content-length": lengthHeader }) });
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.subarray(i, i + 7));
        controller.close();
      },
    });
    const admitted = await readBoundedMultipart({ body, headers }, bytes.length);
    assert.equal(admitted.ok, true);
    if (!admitted.ok) throw new Error("valid multipart was refused");
    const file = admitted.form.get("files");
    assert.ok(file instanceof File);
    assert.equal(file.name, "fixture.png");
    assert.equal(file.type, "image/png");
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), original);
  }
  const lengthMismatch = await readBoundedMultipart({ body: new Response(bytes).body, headers: new Headers({ "content-type": type, "content-length": String(bytes.length + 1) }) }, bytes.length + 1);
  assert.deepEqual(lengthMismatch, { ok: false, status: 400 });
  const overflow = await readBoundedMultipart({ body: new Response(bytes).body, headers: new Headers({ "content-type": type }) }, bytes.length - 1);
  assert.deepEqual(overflow, { ok: false, status: 413 });
});

test("the whole-request limits preserve the maximum supported file counts and sizes", async () => {
  assert.equal(MAX_UPLOAD_BODY_BYTES, 41 * MiB);
  assert.equal(MAX_AUDIO_BODY_BYTES, 16 * MiB);
  const uploads = new FormData();
  const file = new File([new Uint8Array(MAX_UPLOAD_FILE_BYTES)], "fixture.png", { type: "image/png" });
  for (let i = 0; i < MAX_UPLOAD_FILES; i++) uploads.append("files", file);
  const uploaded = await readBoundedMultipart(new Request("https://fixture.invalid", { method: "POST", body: uploads }), MAX_UPLOAD_BODY_BYTES);
  assert.ok(uploaded.ok);
  assert.deepEqual(uploaded.form.getAll("files").map(value => value instanceof File ? value.size : -1), Array(MAX_UPLOAD_FILES).fill(MAX_UPLOAD_FILE_BYTES));

  const audio = new FormData();
  audio.append("audio", new File([new Uint8Array(MAX_AUDIO_BYTES)], "fixture.webm", { type: "audio/webm" }));
  const recorded = await readBoundedMultipart(new Request("https://fixture.invalid", { method: "POST", body: audio }), MAX_AUDIO_BODY_BYTES);
  assert.ok(recorded.ok);
  const recording = recorded.form.get("audio");
  assert.ok(recording instanceof File);
  assert.equal(recording.size, MAX_AUDIO_BYTES);
});
