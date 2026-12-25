import { test } from "node:test";
import assert from "node:assert/strict";
import { PROVIDER_RESPONSE_MAX_BYTES, readBoundedProviderText } from "./provider-response.ts";
import { mcpCallTool } from "./mcp.ts";
import { loadSearchProfile, searchWeb } from "./web-search.ts";

test("provider refusals never wait for an uncooperative response-body cancel", async t => {
  let cancelled = 0;
  const body = (size = 1) => new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(size)); },
    cancel() { cancelled++; return new Promise<void>(() => {}); },
  });
  const endpoint = { url: "https://fixture.invalid/mcp" };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, endpoint.url);
    return new Response(body(), { status: 307, headers: { location: "https://other.invalid" } });
  });
  const searchProfile = loadSearchProfile({ SEARCH_PROVIDER: "custom", SEARCH_BASE_URL: "https://fixture.invalid/search" });
  const checks = Promise.all([
    assert.rejects(readBoundedProviderText(new Response(body(PROVIDER_RESPONSE_MAX_BYTES + 1))), /1 MiB byte limit/),
    assert.rejects(readBoundedProviderText(new Response(body(), { headers: { "content-length": String(PROVIDER_RESPONSE_MAX_BYTES + 1) } })), /1 MiB byte limit/),
    assert.rejects(mcpCallTool(endpoint, "fixture", {}, undefined), /configure its final URL/),
    searchWeb("fixture", searchProfile, { fetchImpl: async () => new Response(body(), { status: 308, headers: { location: "https://other.invalid" } }) })
      .then(result => assert.deepEqual(result, { ok: false, error: "The search endpoint redirected; configure its final URL." })),
  ]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([checks, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("provider refusal awaited unfinished stream cancellation")), 1000);
    })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  assert.equal(cancelled, 4);
});
