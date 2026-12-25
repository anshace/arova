/**
 * The citation ledger: one numbering for every source the loop has seen.
 *
 * Before this, each web_search call numbered its own results from [1], and the UI re-numbered the
 * deduped source list from [1] again. A second search therefore made every citation point at a
 * different page than the one the model read. The ledger assigns each unique URL a number the first
 * time it is seen and keeps it for the whole loop, so the number in the answer, in the tool output
 * and in the source list are the same number.
 *
 * The report is deliberately blunt: a number the model invented is `unresolved`, and a source it
 * never cited is `uncited`, so the UI can say which claim has no evidence behind it.
 */

export type CitationSource = { index: number; title: string; url: string };
export type CitationLedger = { limit: number; sources: CitationSource[]; byKey: Map<string, CitationSource> };
export type CitationReport = { cited: number[]; unresolved: number[]; uncited: number[] };

/** A fragment is the same page, so it must not earn a second number. */
export function sourceKey(raw: string): string {
  try {
    const url = new URL(raw.trim());
    url.hash = "";
    return url.toString();
  } catch {
    return raw.trim();
  }
}

export function createLedger(limit = 12): CitationLedger {
  return { limit, sources: [], byKey: new Map() };
}

/** Returns the existing entry for a URL, a new one, or null once the loop has spent its budget. */
export function addSource(ledger: CitationLedger, input: { title?: string; url: string }): CitationSource | null {
  const key = sourceKey(input.url);
  if (!key) return null;
  const existing = ledger.byKey.get(key);
  if (existing) return existing;
  if (ledger.sources.length >= ledger.limit) return null;
  const source = { index: ledger.sources.length + 1, title: (input.title ?? "").trim().slice(0, 200) || input.url.trim(), url: input.url.trim() };
  ledger.sources.push(source);
  ledger.byKey.set(key, source);
  return source;
}

const CITE = /\[(\d{1,2})\]/g;

/** True when a punctuation marker was escaped rather than used as Markdown syntax. */
function escapedAt(text: string, index: number): boolean {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) slashes++;
  return slashes % 2 === 1;
}

/** Match whole backtick runs, not individual ticks inside a longer code span. */
function withoutInlineCode(line: string): string {
  const runs = [...line.matchAll(/`+/g)].map(match => ({ at: match.index ?? 0, length: match[0].length }));
  const next = new Array<number>(runs.length);
  const byLength = new Map<number, number>();
  for (let i = runs.length - 1; i >= 0; i--) {
    next[i] = byLength.get(runs[i].length) ?? -1;
    byLength.set(runs[i].length, i);
  }
  let out = "", cursor = 0;
  for (let i = 0; i < runs.length; i++) {
    if (escapedAt(line, runs[i].at) || next[i] < 0) continue;
    const end = runs[next[i]];
    out += line.slice(cursor, runs[i].at) + " ";
    cursor = end.at + end.length;
    i = next[i];
  }
  return out + line.slice(cursor);
}

/**
 * Code is not evidence. An unclosed fence stays code to EOF, including when a model
 * response is interrupted. Longer fences close only on a matching marker of sufficient
 * length. Keep ordinary prose and unmatched inline ticks so real citations remain visible.
 */
function withoutCode(text: string): string {
  let fence: { marker: string; length: number } | null = null;
  const lines: string[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (fence) {
      const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === fence.marker && close[1].length >= fence.length) fence = null;
      lines.push("");
      continue;
    }
    const open = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
    if (open && (open[1][0] === "~" || !open[2].includes("`"))) {
      fence = { marker: open[1][0], length: open[1].length };
      lines.push("");
    } else lines.push(withoutInlineCode(line));
  }
  return lines.join("\n");
}

export function citationReport(answer: string, sources: readonly { index: number; title?: string; url?: string }[]): CitationReport {
  const numbers = new Set<number>();
  const prose = withoutCode(answer);
  for (const match of prose.matchAll(CITE)) {
    if (escapedAt(prose, match.index ?? 0)) continue;
    const n = Number(match[1]);
    if (n > 0) numbers.add(n);
  }
  const known = new Set(sources.map(source => source.index));
  return {
    cited: [...numbers].filter(n => known.has(n)).sort((a, b) => a - b),
    unresolved: [...numbers].filter(n => !known.has(n)).sort((a, b) => a - b),
    uncited: sources.map(source => source.index).filter(n => !numbers.has(n)),
  };
}
