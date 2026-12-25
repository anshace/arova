import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { WORKSPACE_CONTEXT_HEADER } from "./workspace-context.ts";

const MiB = 1024 * 1024;
const fixture = { access: { ok: true, workspaceId: "fixture", role: "operator" } as { ok: boolean; workspaceId?: string; role?: string; error?: string; status?: number } };
Object.assign(globalThis, { __arovaMultipartRouteFixture: fixture });
const stub = (source: string) => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/workspace-access") return { url: stub("export const authorizeWorkspace = async () => globalThis.__arovaMultipartRouteFixture.access;"), shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", new URL("../", import.meta.url)).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

test("media routes refuse oversized and invalid multipart bodies before storage or provider work", async () => {
  const { NextRequest } = await import("next/server");
  const upload = await import("../app/api/upload/route.ts");
  const transcribe = await import("../app/api/transcribe/route.ts");
  const envKeys = ["REQUIRE_SIGNIN", "TRANSCRIBE_BASE_URL", "TRANSCRIBE_API_KEY"];
  const priorEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  const priorFetch = globalThis.fetch;
  const priorNow = Date.now;
  Date.now = () => 1_800_000_000_000;
  let providerCalls = 0;
  globalThis.fetch = async () => { providerCalls++; throw new Error("unexpected provider call"); };
  const select = (workspaceId: string) => { fixture.access = { ok: true, workspaceId, role: "operator" }; };
  const post = (path: string, options: { length?: string; body?: string | ReadableStream<Uint8Array>; workspace?: string; origin?: string } = {}) =>
    new NextRequest(`http://localhost${path}`, { method: "POST", duplex: "half", body: options.body ?? "not a multipart body", headers: {
      "content-type": "multipart/form-data; boundary=fixture",
      origin: options.origin ?? "http://localhost",
      [WORKSPACE_CONTEXT_HEADER]: options.workspace ?? fixture.access.workspaceId ?? "fixture",
      ...(options.length !== undefined ? { "content-length": options.length } : {}),
    } });

  try {
    process.env.REQUIRE_SIGNIN = "1";
    process.env.TRANSCRIBE_BASE_URL = "https://transcribe.example.invalid";
    process.env.TRANSCRIBE_API_KEY = "synthetic-not-a-key";

    for (const [path, handler, cap] of [["/api/upload", upload.POST, 41 * MiB], ["/api/transcribe", transcribe.POST, 16 * MiB]] as const) {
      select(`early-${path}`);
      const request = post(path, { length: String(cap + 1) });
      assert.equal((await handler(request)).status, 413, `${path} rejects an excessive announced size before parsing`);
      assert.equal((await handler(post(path, { length: "invalid" }))).status, 400);

      let produced = 0, cancelled = false;
      const chunk = new Uint8Array(MiB);
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (produced >= Math.ceil(cap / MiB) + 4) { controller.close(); return; }
          produced++; controller.enqueue(chunk);
        },
        cancel() { cancelled = true; },
      });
      assert.equal((await handler(post(path, { body }))).status, 413, `${path} uses actual stream bytes without a length header`);
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.ok(cancelled, `${path} stops consuming after crossing its cap`);
      assert.ok(produced < Math.ceil(cap / MiB) + 4);

      select(`guard-${path}`);
      assert.equal((await handler(post(path, { length: String(cap + 1), origin: "https://other.example.invalid" }))).status, 403);
      assert.equal((await handler(post(path, { length: String(cap + 1), workspace: "stale" }))).status, 409);
      fixture.access = { ok: false, error: "Sign in.", status: 401 };
      const unauthorized = post(path, { length: String(cap + 1) });
      assert.equal((await handler(unauthorized)).status, 401);
      assert.equal(unauthorized.bodyUsed, false, "authorization must precede body admission");
    }

    select("existing-file-limits");
    const formPost = (path: string, form: FormData) => new NextRequest(`http://localhost${path}`, {
      method: "POST", body: form, headers: { origin: "http://localhost", [WORKSPACE_CONTEXT_HEADER]: "existing-file-limits" },
    });
    const tooMany = new FormData();
    for (let i = 0; i < 5; i++) tooMany.append("files", new File(["fixture"], "fixture.txt", { type: "text/plain" }));
    const tooManyResponse = await upload.POST(formPost("/api/upload", tooMany));
    assert.equal(tooManyResponse.status, 400);
    assert.match((await tooManyResponse.json()).error, /At most 4 files/);
    const oversizedFile = new FormData();
    oversizedFile.append("files", new File([new Uint8Array(10 * MiB + 1)], "fixture.png", { type: "image/png" }));
    const oversizedFileResponse = await upload.POST(formPost("/api/upload", oversizedFile));
    assert.equal(oversizedFileResponse.status, 413);
    assert.match((await oversizedFileResponse.json()).error, /over the 10 MB cap/);
    const oversizedRecording = new FormData();
    oversizedRecording.append("audio", new File([new Uint8Array(15 * MiB + 1)], "fixture.webm", { type: "audio/webm" }));
    const oversizedRecordingResponse = await transcribe.POST(formPost("/api/transcribe", oversizedRecording));
    assert.equal(oversizedRecordingResponse.status, 413);
    assert.match((await oversizedRecordingResponse.json()).error, /over the 15 MB cap/);

    select("limited-upload");
    for (let i = 0; i < 10; i++) assert.equal((await upload.POST(post("/api/upload"))).status, 400);
    assert.equal((await upload.POST(post("/api/upload", { length: String(42 * MiB) }))).status, 429, "rate limiting must precede body admission");

    select("disabled-transcription");
    delete process.env.TRANSCRIBE_API_KEY;
    assert.equal((await transcribe.POST(post("/api/transcribe", { length: String(17 * MiB) }))).status, 501, "disabled transcription remains unavailable before body admission");
    assert.equal(providerCalls, 0);
  } finally {
    globalThis.fetch = priorFetch;
    Date.now = priorNow;
    for (const key of envKeys) {
      if (priorEnv[key] === undefined) delete process.env[key];
      else process.env[key] = priorEnv[key];
    }
    hooks.deregister();
  }
});
