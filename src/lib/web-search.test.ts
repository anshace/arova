import { test } from "node:test";
import assert from "node:assert/strict";
import { formatSearchResults, loadSearchProfile, searchWeb } from "./web-search.ts";
import { PROVIDER_RESPONSE_MAX_BYTES } from "./provider-response.ts";

const searxng = loadSearchProfile({ SEARCH_PROVIDER: "searxng", SEARCH_BASE_URL: "https://search.example" });
const brave = loadSearchProfile({ SEARCH_PROVIDER: "brave", BRAVE_SEARCH_API_KEY: "k" });

test("the profile is configured only when its required fields exist", () => {
  assert.equal(searxng.configured, true);
  assert.equal(brave.configured, true);
  assert.equal(loadSearchProfile({ SEARCH_PROVIDER: "brave" }).configured, false, "Brave without a key is not configured");
  assert.equal(loadSearchProfile({ SEARCH_PROVIDER: "searxng" }).configured, false, "SearXNG needs a base URL");
  assert.equal(loadSearchProfile({}).configured, false);
});

test("SearXNG is called with the JSON format and a q parameter", async () => {
  let seen = "";
  const result = await searchWeb("open source agents", searxng, {
    fetchImpl: async url => {
      seen = String(url);
      return new Response(JSON.stringify({ results: [{ title: "A", url: "https://a.example", content: "alpha" }, { title: "B", url: "https://b.example", snippet: "beta" }] }), { status: 200 });
    },
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.results.length, 2);
    assert.equal(result.results[0].title, "A");
    assert.equal(result.results[1].snippet, "beta");
  }
  assert.match(seen, /\/search\?/);
  assert.match(seen, /format=json/);
  assert.match(seen, /q=open\+source\+agents/);
});

test("Brave sends its subscription token and reads web.results", async () => {
  let token = "";
  const result = await searchWeb("query", brave, {
    fetchImpl: async (_url, init) => {
      token = String((init?.headers as Record<string, string>)["x-subscription-token"] ?? "");
      return new Response(JSON.stringify({ web: { results: [{ title: "B", url: "https://b.example", description: "desc" }] } }), { status: 200 });
    },
  });
  assert.equal(result.ok, true);
  assert.equal(token, "k");
  if (result.ok) assert.equal(result.results[0].snippet, "desc");
});

test("a local endpoint is refused unless SEARCH_ALLOW_LOCAL=1", async () => {
  const local = loadSearchProfile({ SEARCH_PROVIDER: "searxng", SEARCH_BASE_URL: "http://localhost:8888" });
  const result = await searchWeb("q", local, { fetchImpl: async () => new Response("{}") });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /SEARCH_ALLOW_LOCAL/);
  const allowed = { ...local, allowLocal: true };
  const ok = await searchWeb("q", allowed, { fetchImpl: async () => new Response(JSON.stringify({ results: [{ title: "L", url: "https://l.example", content: "local" }] })) });
  assert.equal(ok.ok, true);
});

test("a remote endpoint must be https, so a key and the query never ride plain http", async () => {
  const profile = loadSearchProfile({ SEARCH_PROVIDER: "custom", SEARCH_BASE_URL: "http://search.example", SEARCH_API_KEY: "secret" });
  let called = false;
  const result = await searchWeb("q", profile, { fetchImpl: async () => { called = true; return new Response("{}"); } });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /https/);
  assert.equal(called, false, "the request is refused before anything is sent");
});

test("an HTTP error and an empty result set are refusals, not fabricated answers", async () => {
  const failed = await searchWeb("q", searxng, { fetchImpl: async () => new Response("no", { status: 503 }) });
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.match(failed.error, /503/);
  const empty = await searchWeb("q", searxng, { fetchImpl: async () => new Response(JSON.stringify({ results: [] })) });
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.match(empty.error, /no usable results/);
});

test("sources are numbered and carried separately for the UI", () => {
  const formatted = formatSearchResults([{ title: "A", url: "https://a.example", snippet: "alpha" }]);
  assert.match(formatted.text, /\[1\] A/);
  assert.deepEqual(formatted.sources, [{ title: "A", url: "https://a.example" }]);
});

test("malformed provider rows do not hide usable results and the limit applies to valid entries", async () => {
  const valid = Array.from({ length: 7 }, (_, i) => ({
    title: i === 0 ? "First\nresult" : "Result " + i,
    url: "https://result.example/page?" + i + "#section",
    content: "Readable " + i,
  }));
  const body = { results: [
    null, false, 123, "garbage", [], { title: "Missing URL" },
    { url: "https://" }, { url: "https://bad host.example/" }, { url: "https://fixture:placeholder@result.example/" },
    { url: "https://result.example/\nsynthetic" }, { url: "https://result.example/\u2028synthetic" }, { url: "file:///tmp/no" },
    ...valid,
  ] };
  const result = await searchWeb("query", searxng, { fetchImpl: async () => new Response(JSON.stringify(body)) });
  assert.ok(result.ok);
  assert.deepEqual(result.results.map(r => r.url), valid.slice(0, 5).map(r => r.url));
  assert.equal(result.results[0].title, "First result");
  assert.equal(result.results[4].snippet, "Readable 4");
});

test("Brave skips a malformed row and retains a valid HTTP result", async () => {
  const result = await searchWeb("query", brave, {
    fetchImpl: async () => new Response(JSON.stringify({ web: { results: [null, { url: "http://example.org/ref?q=exact#anchor", description: "A useful source" }] } })),
  });
  assert.ok(result.ok);
  assert.deepEqual(result.results, [{ title: "http://example.org/ref?q=exact#anchor", url: "http://example.org/ref?q=exact#anchor", snippet: "A useful source" }]);
});

test("valid JSON with no usable result shape is an empty response, not a transport failure", async () => {
  for (const [profile, body] of [[searxng, null], [searxng, { results: [null, { url: "https://" }] }], [brave, { web: null }]] as const) {
    const result = await searchWeb("query", profile, { fetchImpl: async () => new Response(JSON.stringify(body)) });
    assert.deepEqual(result, { ok: false, error: "The search provider returned no usable results." });
  }
});

test("an unreadable response is distinguished from transport failure", async () => {
  const invalid = await searchWeb("query", searxng, { fetchImpl: async () => new Response("not JSON") });
  assert.deepEqual(invalid, { ok: false, error: "The search provider returned unreadable JSON." });
  const offline = await searchWeb("query", searxng, { fetchImpl: async () => { throw new TypeError("private fixture detail"); } });
  assert.equal(offline.ok, false);
  if (!offline.ok) {
    assert.match(offline.error, /could not be reached/);
    assert.doesNotMatch(offline.error, /private fixture detail/);
  }
});

test("an oversized provider body is refused, even when it starts with usable sources and claims a small length", async () => {
  const encoder = new TextEncoder();
  const valid = JSON.stringify({ results: [{ title: "Observed", url: "https://example.org/source#exact", content: "fixture" }] });
  const prefix = encoder.encode(valid);
  const chunks = [prefix, encoder.encode(" ".repeat(PROVIDER_RESPONSE_MAX_BYTES)), encoder.encode(" "), encoder.encode(" ")];
  let cancelled = false;
  let i = 0;
  const oversized = await searchWeb("query", searxng, { fetchImpl: async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i === chunks.length) controller.close();
      else controller.enqueue(chunks[i++]);
    },
    cancel() { cancelled = true; },
  }), { headers: { "content-length": String(prefix.byteLength) } }) });
  assert.deepEqual(oversized, { ok: false, error: "The search provider response exceeded the 1 MiB byte limit." });
  assert.equal(cancelled, true);
  const usable = await searchWeb("query", searxng, { fetchImpl: async () => new Response(valid) });
  assert.ok(usable.ok);
  assert.equal(usable.results[0].url, "https://example.org/source#exact");
});

test("configured search endpoints cannot redirect a query or subscription token", async () => {
  let calls = 0;
  const result = await searchWeb("fixture query", brave, { fetchImpl: async (url, init) => {
    calls++;
    assert.equal(new URL(String(url)).hostname, "api.search.brave.com");
    assert.equal(init?.redirect, "manual");
    assert.equal((init?.headers as Record<string, string>)["x-subscription-token"], "k");
    return new Response(null, { status: 308, headers: { location: "http://different.invalid/search" } });
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result, { ok: false, error: "The search endpoint redirected; configure its final URL." });
});
