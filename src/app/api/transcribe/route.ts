import { NextRequest, NextResponse } from "next/server";
import { readBoundedProviderText } from "@/lib/provider-response";
import { authorizeWorkspace } from "@/lib/workspace-access";
import { checkExpectedWorkspace, WORKSPACE_CONTEXT_HEADER } from "@/lib/workspace-context";
import { allowWrite, sameOrigin, type Bucket } from "@/lib/write-guard";
import { MAX_AUDIO_BODY_BYTES, MAX_AUDIO_BYTES, readBoundedMultipart } from "@/lib/multipart-body";

export const dynamic = "force-dynamic";

/**
 * Spec 52 — the voice door. Browser audio in, transcript text out, through an env-driven
 * Whisper-compatible endpoint (`TRANSCRIBE_BASE_URL` + `TRANSCRIBE_API_KEY` + `TRANSCRIBE_MODEL`,
 * the same env-edit pattern as every provider). The audio is forwarded and never stored; the
 * transcript is returned to the composer as a draft the person reviews before sending — the
 * microphone never sends anything to a seat by itself. Without a provider the route refuses with
 * exactly what is missing.
 */
const writeBuckets: Map<string, Bucket> = ((globalThis as { __arovaTranscribeBuckets?: Map<string, Bucket> }).__arovaTranscribeBuckets ??= new Map());

export async function POST(request: NextRequest) {
  if (!sameOrigin(request.headers.get("origin"), request.nextUrl.host)) return NextResponse.json({ error: "Cross-origin transcription is refused." }, { status: 403 });
  const access = await authorizeWorkspace("write");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { workspaceId } = access;
  const expected = checkExpectedWorkspace(request.headers.get(WORKSPACE_CONTEXT_HEADER), workspaceId, process.env.REQUIRE_SIGNIN === "1");
  if (!expected.ok) return NextResponse.json({ code: expected.code, error: expected.error }, { status: expected.status });
  if (!allowWrite(writeBuckets, workspaceId, { burst: 6, perMinute: 20 }).ok) return NextResponse.json({ error: "That is a lot of dictation at once — try again shortly." }, { status: 429 });

  const base = process.env.TRANSCRIBE_BASE_URL?.replace(/\/$/, "");
  if (!base || !process.env.TRANSCRIBE_API_KEY) {
    return NextResponse.json({ error: `No transcription provider is configured on this server${!base ? " — set TRANSCRIBE_BASE_URL" : ""}${!process.env.TRANSCRIBE_API_KEY ? `${!base ? " and " : " — set "}TRANSCRIBE_API_KEY` : ""}. The microphone stays off until one exists.` }, { status: 501 });
  }

  const admitted = await readBoundedMultipart(request, MAX_AUDIO_BODY_BYTES);
  if (!admitted.ok) return NextResponse.json({ error: admitted.status === 413 ? "The multipart recording is over the 16 MiB request cap." : "The body must be multipart form data with an `audio` file." }, { status: admitted.status });
  const audio = admitted.form.get("audio");
  if (!(audio instanceof File)) return NextResponse.json({ error: "The body must be multipart form data with an `audio` file." }, { status: 400 });
  if (audio.size > MAX_AUDIO_BYTES) return NextResponse.json({ error: "That recording is over the 15 MB cap — dictation is for messages, not lectures." }, { status: 413 });

  const upstream = new FormData();
  upstream.append("file", audio, audio.name || "dictation.webm");
  upstream.append("model", process.env.TRANSCRIBE_MODEL || "whisper-1");
  const res = await fetch(`${base}/audio/transcriptions`, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.TRANSCRIBE_API_KEY}` },
    body: upstream,
    signal: AbortSignal.timeout(60_000),
  }).catch(() => null);
  if (!res) return NextResponse.json({ error: "The transcription provider did not answer." }, { status: 502 });
  if (!res.ok) {
    // Provider errors can contain private audio or connection details; status alone is public.
    void res.body?.cancel().catch(() => {});
    return NextResponse.json({ error: `The transcription provider refused (${res.status}).` }, { status: 502 });
  }
  try {
    const body: unknown = JSON.parse(await readBoundedProviderText(res));
    if (!body || typeof body !== "object" || !("text" in body) || typeof body.text !== "string") throw new Error("Invalid transcript");
    return NextResponse.json({ ok: true, text: body.text.slice(0, 8000) });
  } catch {
    return NextResponse.json({ error: "The transcription provider returned an unreadable or oversized transcript." }, { status: 502 });
  }
}
