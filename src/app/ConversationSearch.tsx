"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { expectedWorkspaceHeaders } from "@/lib/workspace-context";

type Hit = { id: string; author: string; createdAt: string; snippet: string };
type Results = { matches: Hit[]; scanned: number; next: string | null };
type RecordChunk = { id: string; author: string; createdAt: string; text: string; nextOffset: number | null };
const failure = "Saved history could not be read. Refresh or try again.";
const nullableString = (x: unknown): x is string | null => x === null || typeof x === "string";
const metadata = (x: unknown): x is { id: string; author: string; createdAt: string } => {
  if (!x || typeof x !== "object") return false;
  const row = x as Record<string, unknown>;
  return typeof row.id === "string" && typeof row.author === "string" && typeof row.createdAt === "string" && Number.isFinite(Date.parse(row.createdAt));
};
const asResults = (x: Record<string, unknown>): Results => {
  if (!Array.isArray(x.matches) || !x.matches.every(m => metadata(m) && "snippet" in m && typeof m.snippet === "string") ||
    typeof x.scanned !== "number" || !Number.isSafeInteger(x.scanned) || x.scanned < 0 || !nullableString(x.next)) throw new Error(failure);
  return { matches: x.matches as Hit[], scanned: x.scanned, next: x.next };
};
const asRecord = (value: unknown, expectedId: string, offset: number): RecordChunk | null => {
  if (value === null) return null;
  if (!metadata(value) || value.id !== expectedId || !("text" in value) || typeof value.text !== "string" || !("nextOffset" in value) ||
    !(value.nextOffset === null || (typeof value.nextOffset === "number" && Number.isSafeInteger(value.nextOffset) && value.nextOffset > offset))) throw new Error(failure);
  return { ...value, text: value.text, nextOffset: value.nextOffset };
};

/** Parent keys this by workspace, account/role generation and selected conversation. A
 * reader never imports historical rows into the mutable board or composer window. */
export function ConversationSearch({ workspaceId, kind, subjectId }: { workspaceId: string; kind: "seat" | "team"; subjectId: string }) {
  const queryId = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Results | null>(null);
  const [record, setRecord] = useState<RecordChunk | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  function reset(value: string) {
    active.current?.abort(); active.current = null;
    setQuery(value); setResults(null); setRecord(null); setNotice(""); setBusy(false);
  }
  async function request(params: Record<string, string>, consume: (data: Record<string, unknown>) => void) {
    active.current?.abort();
    const controller = new AbortController(); active.current = controller;
    setBusy(true); setNotice("");
    try {
      const r = await fetch("/api/history/search", {
        method: "POST", headers: expectedWorkspaceHeaders(workspaceId), cache: "no-store",
        body: new URLSearchParams({ kind, subjectId, ...params }), signal: controller.signal,
      });
      if (!r.ok) throw new Error(failure);
      const data: unknown = await r.json();
      if (controller.signal.aborted || active.current !== controller) return;
      if (!data || typeof data !== "object" || !("workspaceId" in data) || data.workspaceId !== workspaceId) throw new Error(failure);
      consume(data as Record<string, unknown>);
    } catch {
      if (!controller.signal.aborted && active.current === controller) {
        // A refusal or stale workspace may mean previously returned content is no longer safe.
        setResults(null); setRecord(null); setNotice(failure);
      }
    } finally {
      if (!controller.signal.aborted && active.current === controller) { active.current = null; setBusy(false); }
    }
  }
  function scan(beforeId?: string) {
    const q = query.trim();
    if (q.length < 2 || q.length > 160) return;
    setRecord(null); setResults(null);
    void request({ q, ...(beforeId ? { beforeId } : {}) }, data => setResults(asResults(data)));
  }
  function openRecord(id: string, offset = 0) {
    setRecord(null);
    void request({ recordId: id, offset: String(offset) }, data => {
      const selected = asRecord(data.record, id, offset);
      setRecord(selected);
      if (!selected) setNotice("This saved record is no longer available.");
    });
  }
  function submit(e: FormEvent) { e.preventDefault(); scan(); }

  return <details className="conversation-search" onToggle={event => { if (!event.currentTarget.open) reset(""); }}>
    <summary>Search saved conversation</summary>
    <p className="hint">Search all saved history in this conversation, including records outside the loaded thread. Each search scans a bounded page of earlier messages.</p>
    <form className="history-search-form" onSubmit={submit}>
      <div className="field"><label htmlFor={queryId}>Search saved history</label><input id={queryId} maxLength={160} minLength={2} value={query} onChange={event => reset(event.target.value)} /></div>
      <button type="submit" className="ghost" disabled={busy || query.trim().length < 2}>Search</button>
    </form>
    <div role="status" aria-live="polite" className="hint">
      {busy ? "Reading saved history…" : notice || (results && `${results.scanned} saved records scanned. ${results.matches.length} matching records.`)}
    </div>
    {results && <>
      {!results.matches.length && <p>No matches in this page of saved records.</p>}
      <ul className="history-search-results">
        {results.matches.map(hit => <li key={hit.id}>
          <button className="ghost history-result" type="button" disabled={busy} aria-label={`Open saved record by ${hit.author}: ${hit.snippet}`} onClick={() => openRecord(hit.id)}>
            <strong>{hit.author}</strong><time dateTime={hit.createdAt}>{new Date(hit.createdAt).toLocaleString()}</time><span>{hit.snippet}</span>
          </button>
        </li>)}
      </ul>
      {results.next && <button className="ghost" disabled={busy} type="button" onClick={() => scan(results.next!)}>Search earlier records</button>}
      <button className="ghost" disabled={busy} type="button" onClick={() => scan()}>Search from latest</button>
    </>}
    {record && <section className="history-record" aria-label="Selected saved record">
      <h3>Saved record</h3><strong>{record.author}</strong> <time dateTime={record.createdAt}>{new Date(record.createdAt).toLocaleString()}</time>
      <p className="entry-text">{record.text || "No visible text in this portion."}</p>
      {record.nextOffset !== null && <button className="ghost" type="button" disabled={busy} onClick={() => openRecord(record.id, record.nextOffset!)}>Read next portion</button>}
      <button className="ghost" type="button" onClick={() => setRecord(null)}>Close saved record</button>
    </section>}
  </details>;
}
