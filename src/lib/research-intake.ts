import { clampExcerpt, normaliseSourceUrl, sourceHost } from "./research.ts";

export type ResearchIntakeInput = {
  workspaceId: string;
  projectId: string;
  url?: string;
  text?: string;
  title?: string;
  note?: string;
  tag?: string;
};

export type ResearchIntakeRow = {
  workspaceId: string;
  projectId: string;
  url: string;
  host: string;
  title: string;
  excerpt: string;
  note: string;
  tag: string;
  addedBy: "person";
  fetchedAt: Date | null;
};

export type ResearchIntakeResult<Source> =
  | { ok: true; source: Source; kind: "fetched" | "pasted" }
  | { ok: false; error: string; sourceId?: string };

export type ResearchIntakeDeps<Source> = {
  findByUrl: (scope: { workspaceId: string; projectId: string; url: string }) => Promise<Source | undefined>;
  /** This must be the existing policy-validated web fetch, never a raw redirect follower. */
  fetchSource: (url: string) => Promise<{ ok: true; url: string; title: string; output: string } | { ok: false; error: string }>;
  insert: (value: ResearchIntakeRow) => Promise<Source>;
  now?: () => Date;
};

/** The policy-checked intake flow, separated from storage and transport for offline tests. */
export async function collectResearchIntake<Source extends { id: string }>(input: ResearchIntakeInput, deps: ResearchIntakeDeps<Source>): Promise<ResearchIntakeResult<Source>> {
  let url = input.url?.trim() ? normaliseSourceUrl(input.url) : null;
  if (input.url?.trim() && !url) return { ok: false, error: "That is not an http(s) URL." };

  const existingAt = (url: string) => deps.findByUrl({ workspaceId: input.workspaceId, projectId: input.projectId, url });
  const duplicate = (source: Source) => ({ ok: false as const, error: "That URL is already in this project.", sourceId: source.id });
  if (url) {
    const existing = await existingAt(url);
    if (existing) return duplicate(existing);
  }

  const pasted = input.text?.trim() ?? "";
  if (!url && pasted.length < 10) return { ok: false, error: "Give a URL to fetch, or paste at least a sentence of the source." };

  let title = input.title?.trim().slice(0, 300) ?? "";
  let excerpt = "";
  let host = url ? sourceHost(url) : "";
  let fetchedAt: Date | null = null;
  if (!pasted) {
    const fetched = await deps.fetchSource(url!);
    if (!fetched.ok) return { ok: false, error: fetched.error };
    // The fetch adapter has already validated each redirect. Cite and deduplicate
    // the actual page from which the excerpt came, not the initial link.
    const finalUrl = normaliseSourceUrl(fetched.url);
    if (!finalUrl) return { ok: false, error: "The fetched source did not have a usable final URL." };
    if (finalUrl !== url) {
      const existing = await existingAt(finalUrl);
      if (existing) return duplicate(existing);
    }
    url = finalUrl;
    title = title || fetched.title.slice(0, 300);
    excerpt = clampExcerpt(fetched.output);
    host = sourceHost(url);
    fetchedAt = deps.now?.() ?? new Date();
  } else {
    excerpt = clampExcerpt(pasted);
    title = title || "Pasted note";
  }

  try {
    const source = await deps.insert({
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      url: url ?? "",
      host,
      title,
      excerpt,
      note: (input.note ?? "").trim().slice(0, 600),
      tag: (input.tag ?? "").trim().slice(0, 40),
      addedBy: "person",
      fetchedAt,
    });
    return { ok: true, source, kind: fetchedAt ? "fetched" : "pasted" };
  } catch {
    const existing = url ? await existingAt(url) : undefined;
    if (existing) return duplicate(existing);
    return { ok: false, error: "The source could not be saved." };
  }
}
