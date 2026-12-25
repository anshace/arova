import { test } from "node:test";
import assert from "node:assert/strict";
import { clampExcerpt, normaliseSourceUrl, researchBrief, sourceHost } from "./research.ts";

test("a URL is normalised without its fragment and rejects non-web schemes", () => {
  assert.equal(normaliseSourceUrl(" https://Example.com/a?b=1#frag "), "https://example.com/a?b=1");
  assert.equal(normaliseSourceUrl("not a url"), null);
  assert.equal(normaliseSourceUrl("javascript:alert(1)"), null);
  assert.equal(sourceHost("https://example.com/x"), "example.com");
});

test("an excerpt is collapsed and says where it was cut", () => {
  const long = clampExcerpt("x".repeat(30), 10);
  assert.match(long, /truncated at 10 characters of 30/);
  assert.equal(clampExcerpt("a\n\n b"), "a b");
});

test("the brief numbers sources and resolves findings against those numbers", () => {
  const sources = [
    { id: "s2", url: "https://b.example/x", host: "b.example", title: "Second", excerpt: "", note: "", tag: "market", pinned: true },
    { id: "s1", url: "https://a.example/x", host: "a.example", title: "First", excerpt: "", note: "", tag: "", pinned: false },
  ];
  const brief = researchBrief(
    { name: "Pricing", question: "What do rivals charge?", status: "ACTIVE" },
    sources,
    [{ text: "Most charge per seat.", sourceIds: ["s1", "missing"] }],
  );
  assert.match(brief, /^# Pricing/m);
  assert.match(brief, /What do rivals charge\?/);
  assert.match(brief, /1\. Second/);
  assert.match(brief, /2\. First/);
  assert.match(brief, /Most charge per seat\. \[2\] \(1 cited source unavailable\)\n/);
  assert.match(brief, /2 source\(s\) · 1 finding\(s\)/);
});

test("an empty project says so instead of printing empty headings", () => {
  const brief = researchBrief({ name: "Empty", question: "", status: "ACTIVE" }, [], []);
  assert.match(brief, /No findings recorded\./);
  assert.match(brief, /No sources yet\./);
});

test("a finding whose sources are unavailable differs from one that never cited a source", () => {
  const brief = researchBrief(
    { name: "Evidence", question: "", status: "ACTIVE" },
    [],
    [
      { text: "Originally sourced.", sourceIds: ["missing-1", "missing-2"] },
      { text: "Personal observation.", sourceIds: [] },
    ],
  );
  assert.match(brief, /- Originally sourced\. \(2 cited sources unavailable\)\n/);
  assert.match(brief, /- Personal observation\. \(no source cited\)\n/);
  assert.doesNotMatch(brief, /missing-1|missing-2|Originally sourced\. \(no source cited\)/);
  assert.match(brief, /No sources yet\./);
});

test("available citations preserve order and numbering, duplicate or unavailable IDs are not invented", () => {
  const sources = [
    { id: "a", url: "https://a.example/", host: "a.example", title: "A", excerpt: "", note: "", tag: "", pinned: false },
    { id: "b", url: "https://b.example/", host: "b.example", title: "B", excerpt: "", note: "", tag: "", pinned: true },
    { id: "c", url: "https://c.example/", host: "c.example", title: "C", excerpt: "", note: "", tag: "", pinned: false },
  ];
  const brief = researchBrief(
    { name: "Evidence", question: "", status: "ACTIVE" },
    sources,
    [
      { text: "Mixed.", sourceIds: ["c", "missing-1", "b", "c", "missing-1", "missing-2"] },
      { text: "Known only.", sourceIds: ["b", "a"] },
    ],
  );
  assert.match(brief, /- Mixed\. \[3, 1\] \(2 cited sources unavailable\)\n/);
  assert.match(brief, /- Known only\. \[1, 2\]\n/);
  assert.match(brief, /1\. B — https:\/\/b\.example\//);
  assert.match(brief, /2\. A — https:\/\/a\.example\//);
  assert.match(brief, /3\. C — https:\/\/c\.example\//);
  assert.doesNotMatch(brief, /missing-1|missing-2/);
  assert.deepEqual(sources.map(s => s.id), ["a", "b", "c"]);
});
