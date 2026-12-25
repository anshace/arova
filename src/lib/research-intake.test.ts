import { test } from "node:test";
import assert from "node:assert/strict";
import { collectResearchIntake, type ResearchIntakeDeps, type ResearchIntakeRow } from "./research-intake.ts";

type Row = ResearchIntakeRow & { id: string };

const at = new Date("2026-12-25T10:00:00.000Z");
const input = { workspaceId: "w1", projectId: "p1", url: "https://short.example/a#link" };
const finalUrl = "https://source.example/article?language=en";
const fixture = (options: { race?: boolean; refused?: boolean; invalidFinal?: boolean } = {}) => {
  const rows: Row[] = [];
  const lookups: { workspaceId: string; projectId: string; url: string }[] = [];
  const fetched: string[] = [];
  let attempts = 0;
  const deps: ResearchIntakeDeps<Row> = {
    findByUrl: async scope => {
      lookups.push(scope);
      return rows.find(row => row.workspaceId === scope.workspaceId && row.projectId === scope.projectId && row.url === scope.url);
    },
    fetchSource: async url => {
      fetched.push(url);
      if (options.refused) return { ok: false, error: "Fetch policy refused the redirect." };
      return { ok: true, url: options.invalidFinal ? "not a URL" : finalUrl + "#section", title: "Actual article", output: "Readable evidence from the final page." };
    },
    insert: async value => {
      attempts++;
      const row = { ...value, id: "source-" + attempts };
      rows.push(row);
      if (options.race) throw new Error("duplicate insert");
      return row;
    },
    now: () => at,
  };
  return { deps, rows, lookups, fetched, insertionCount: () => attempts };
};

test("fetched research cites the final validated page, not the original redirect", async () => {
  const { deps, rows, lookups, fetched } = fixture();
  const result = await collectResearchIntake(input, deps);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.kind, "fetched");
  assert.equal(result.source.url, finalUrl);
  assert.equal(result.source.host, "source.example");
  assert.equal(result.source.title, "Actual article");
  assert.equal(result.source.fetchedAt?.toISOString(), at.toISOString());
  assert.match(result.source.excerpt, /final page/);
  assert.deepEqual(fetched, ["https://short.example/a"]);
  assert.deepEqual(lookups.map(s => s.url), ["https://short.example/a", finalUrl]);
  assert.equal(rows.length, 1);
});

test("redirect aliases deduplicate within a project without confusing another workspace", async () => {
  const f = fixture();
  const first = await collectResearchIntake(input, f.deps);
  assert.ok(first.ok);
  const alias = await collectResearchIntake({ ...input, url: "https://short.example/b" }, f.deps);
  assert.deepEqual(alias, { ok: false, error: "That URL is already in this project.", sourceId: first.source.id });
  assert.equal(f.insertionCount(), 1, "the redirect alias is not inserted");
  const count = f.fetched.length;
  const direct = await collectResearchIntake({ ...input, url: finalUrl }, f.deps);
  assert.equal(direct.ok, false);
  assert.equal(f.fetched.length, count, "a known canonical URL doesn't fetch again");
  const other = await collectResearchIntake({ ...input, workspaceId: "w2", projectId: "p2" }, f.deps);
  assert.ok(other.ok);
  assert.equal(other.source.workspaceId, "w2");
  assert.equal(other.source.projectId, "p2");
  assert.equal(f.rows.length, 2);
  assert.ok(f.lookups.some(s => s.workspaceId === "w2" && s.projectId === "p2" && s.url === finalUrl));
});

test("a concurrent duplicate insert is recovered using the final scoped URL", async () => {
  const f = fixture({ race: true });
  const result = await collectResearchIntake(input, f.deps);
  assert.deepEqual(result, { ok: false, error: "That URL is already in this project.", sourceId: "source-1" });
  assert.equal(f.rows.length, 1);
  assert.deepEqual(f.lookups.at(-1), { workspaceId: "w1", projectId: "p1", url: finalUrl });
});

test("a pasted excerpt retains its given URL as unverified provenance and never fetches it", async () => {
  const f = fixture();
  const result = await collectResearchIntake({ ...input, text: "Text supplied by the person.", title: "My excerpt" }, f.deps);
  assert.ok(result.ok);
  assert.equal(result.kind, "pasted");
  assert.equal(result.source.url, "https://short.example/a");
  assert.equal(result.source.host, "short.example");
  assert.equal(result.source.fetchedAt, null);
  assert.equal(result.source.excerpt, "Text supplied by the person.");
  assert.deepEqual(f.fetched, []);
  assert.equal(f.lookups.length, 1);
});

test("a refused fetch or invalid final URL cannot save evidence or bypass the fetch policy", async () => {
  const refused = fixture({ refused: true });
  const outcome = await collectResearchIntake(input, refused.deps);
  assert.deepEqual(outcome, { ok: false, error: "Fetch policy refused the redirect." });
  assert.equal(refused.insertionCount(), 0);
  const malformed = fixture({ invalidFinal: true });
  const invalid = await collectResearchIntake(input, malformed.deps);
  assert.equal(invalid.ok, false);
  assert.equal(malformed.insertionCount(), 0);
});
