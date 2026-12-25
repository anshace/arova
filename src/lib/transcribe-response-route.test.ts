import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { WORKSPACE_CONTEXT_HEADER } from "./workspace-context.ts";
import { PROVIDER_RESPONSE_MAX_BYTES } from "./provider-response.ts";

test("transcription reads a bounded plain transcript and refuses invalid or excessive responses without leaking diagnostics", async () => {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@/lib/workspace-access") return { url: "data:text/javascript,export const authorizeWorkspace=async()=>({ok:true,workspaceId:'transcribe-fixture'})", shortCircuit: true };
      if (specifier === "next/server") return next("next/server.js", context);
      if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", new URL("../", import.meta.url)).href, shortCircuit: true };
      return next(specifier, context);
    },
  });
  const env = { TRANSCRIBE_BASE_URL: process.env.TRANSCRIBE_BASE_URL, TRANSCRIBE_API_KEY: process.env.TRANSCRIBE_API_KEY };
  const prior = globalThis.fetch;
  try {
    process.env.TRANSCRIBE_BASE_URL = "https://fixture.invalid";
    process.env.TRANSCRIBE_API_KEY = "synthetic";
    const { NextRequest } = await import("next/server");
    const { POST } = await import("../app/api/transcribe/route.ts");
    const run = async (res: Response) => {
      globalThis.fetch = async () => res;
      const body = new FormData();
      body.set("audio", new File(["fixture"], "dictation.webm", { type: "audio/webm" }));
      return POST(new NextRequest("http://localhost/api/transcribe", { method: "POST", body, headers: { origin: "http://localhost", [WORKSPACE_CONTEXT_HEADER]: "transcribe-fixture" } }));
    };
    const words = "字".repeat(8010);
    const valid = await run(Response.json({ text: words, usage: { seconds: 9 } }));
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), { ok: true, text: words.slice(0, 8000) });

    let reads = 0, cancelled = false;
    const chunk = new Uint8Array(PROVIDER_RESPONSE_MAX_BYTES / 2);
    const overflow = await run(new Response(new ReadableStream<Uint8Array>({
      pull(ctrl) { if (++reads > 6) ctrl.close(); else ctrl.enqueue(chunk); },
      cancel() { cancelled = true; },
    }), { headers: { "content-length": "2" } }));
    assert.equal(overflow.status, 502);
    assert.equal(cancelled, true);
    assert.ok(reads < 6);
    const malformed = await run(new Response('{"text":'));
    assert.equal(malformed.status, 502);
    const wrongType = await run(Response.json({ text: ["synthetic-private"] }));
    assert.equal(wrongType.status, 502);
    assert.doesNotMatch(await wrongType.text(), /synthetic-private/);

    let discarded = false;
    const refused = await run(new Response(new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode('{"error":{"message":"synthetic-private"}}')); },
      cancel() { discarded = true; },
    }), { status: 429 }));
    assert.equal(refused.status, 502);
    assert.equal(discarded, true);
    assert.match((await refused.json()).error, /429/);
  } finally {
    globalThis.fetch = prior;
    for (const [key, val] of Object.entries(env)) { if (val === undefined) delete process.env[key]; else process.env[key] = val; }
    hooks.deregister();
  }
});
