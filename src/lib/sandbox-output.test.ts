import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { BoundedTextCapture, SANDBOX_OUTPUT_LIMIT, captureRunnerOutput, formatSandboxOutput } from "./sandbox-output.ts";

test("fixed capture retains only the prefix and counts discarded decoded units", () => {
  const capture = new BoundedTextCapture(4);
  capture.append("ab");
  for (let i = 0; i < 1000; i++) capture.append("cd".repeat(100));
  assert.deepEqual(capture.snapshot(), { text: "abcd", unitsReceived: 200_002 });
});

test("string chunks preserve surrogate pairs and never display a clipped half", () => {
  const retained = new BoundedTextCapture(4);
  retained.append("A\uD83D");
  retained.append("\uDE00B");
  retained.append("C");
  assert.deepEqual(retained.snapshot(), { text: "A😀B", unitsReceived: 5 });

  const clipped = new BoundedTextCapture(2);
  clipped.append("A\uD83D");
  clipped.append("\uDE00B");
  assert.deepEqual(clipped.snapshot(), { text: "A", unitsReceived: 4 });
  assert.ok(clipped.snapshot().text.isWellFormed());
});

test("the streaming decoder preserves UTF-8 sequences split across bytes", async () => {
  const stdout = new PassThrough(), stderr = new PassThrough();
  const result = captureRunnerOutput(stdout, stderr);
  const done = Promise.all([once(stdout, "end"), once(stderr, "end")]);
  for (const byte of Buffer.from("A😀é")) stdout.write(Buffer.from([byte]));
  stderr.write(Buffer.from([0xe2, 0x82]));
  stderr.write(Buffer.from([0xac]));
  stdout.end();
  stderr.end();
  await done;
  assert.deepEqual(result(0), { code: 0, stdout: "A😀é", stderr: "€", stdoutUnits: 4, stderrUnits: 1, diagnostic: "" });
});

test("each stream drains and counts independently after its retention cap", async () => {
  const stdout = new PassThrough(), stderr = new PassThrough();
  const result = captureRunnerOutput(stdout, stderr);
  const done = Promise.all([once(stdout, "end"), once(stderr, "end")]);
  for (let i = 0; i < 100; i++) {
    stdout.write("x".repeat(1000));
    stderr.write("e".repeat(500));
  }
  stdout.end();
  stderr.end();
  await done;
  const captured = result(null, "(timed out after 120000ms)", "m".repeat(1000));
  assert.equal(captured.stdout, "x".repeat(SANDBOX_OUTPUT_LIMIT));
  assert.equal(captured.stderr, "e".repeat(SANDBOX_OUTPUT_LIMIT));
  assert.equal(captured.stdoutUnits, 100_000);
  assert.equal(captured.stderrUnits, 50_000);
  assert.ok((captured.diagnostic ?? "").length <= 512);
  const shown = formatSandboxOutput(captured);
  assert.match(shown, /output capture truncated/);
  assert.match(shown, /stdout 100,000 and stderr 50,000 decoded UTF-16 units/);
  assert.doesNotMatch(shown, /characters of 40,001/);
  assert.match(shown, /timed out after 120000ms/);
  assert.ok(shown.length <= SANDBOX_OUTPUT_LIMIT + 1000);
  assert.ok(shown.isWellFormed());
});

test("the combined display cap also preserves complete Unicode and exact length when known", () => {
  const prefix = "A".repeat(SANDBOX_OUTPUT_LIMIT - 1);
  const output = formatSandboxOutput({ code: 0, stdout: prefix + "😀", stderr: "B" });
  assert.ok(output.isWellFormed());
  assert.ok(output.startsWith(prefix + "\n"));
  assert.match(output, /truncated at 20,000 characters of 20,003 \(UTF-16 units\)/);
  assert.equal(formatSandboxOutput({ code: 0, stdout: " hi ", stderr: "there " }), "hi \nthere");
});

test("capture reports loss even when the retained prefix contains only whitespace", () => {
  const output = formatSandboxOutput({ code: 0, stdout: " ".repeat(SANDBOX_OUTPUT_LIMIT), stderr: "", stdoutUnits: SANDBOX_OUTPUT_LIMIT + 1, stderrUnits: 0 });
  assert.match(output, /^… output capture truncated/);
  assert.match(output, /stdout 20,001 and stderr 0 decoded UTF-16 units/);
});
