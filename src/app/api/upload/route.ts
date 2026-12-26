import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import path from "node:path";
import { attachmentDirectory, isAttachmentId, readStoredAttachment } from "@/lib/attachment-storage";
import { authorizeWorkspace } from "@/lib/workspace-access";
import { checkExpectedWorkspace, WORKSPACE_CONTEXT_HEADER } from "@/lib/workspace-context";
import { allowWrite, sameOrigin, type Bucket } from "@/lib/write-guard";
import { MAX_UPLOAD_BODY_BYTES, MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_FILES, readBoundedMultipart } from "@/lib/multipart-body";

export const dynamic = "force-dynamic";

/**
 * Spec 42 — the file door. One route, workspace-scoped, capped: per-file 10 MB, 4 files per
 * request, mime allowlist (images for vision, text-like for inline extraction). Bytes live under
 * .data/attachments/<workspaceId>/ and are referenced by id in the message row — the row never
 * carries the bytes, and a ref is only usable by the workspace that uploaded it.
 */
const writeBuckets: Map<string, Bucket> = ((globalThis as { __arovaUploadBuckets?: Map<string, Bucket> }).__arovaUploadBuckets ??= new Map());
const ALLOWED = [/^image\/(png|jpeg|webp|gif)$/, /^text\//, /^application\/(json|csv|xml)/];
const VISIBLE_NAME = /^[\w .()\-]{1,120}$/;

export async function POST(request: NextRequest) {
  if (!sameOrigin(request.headers.get("origin"), request.nextUrl.host)) return NextResponse.json({ error: "Cross-origin uploads are refused." }, { status: 403 });
  const access = await authorizeWorkspace("write");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { workspaceId } = access;
  const expected = checkExpectedWorkspace(request.headers.get(WORKSPACE_CONTEXT_HEADER), workspaceId, process.env.REQUIRE_SIGNIN === "1");
  if (!expected.ok) return NextResponse.json({ code: expected.code, error: expected.error }, { status: expected.status });
  if (!allowWrite(writeBuckets, workspaceId, { burst: 10, perMinute: 60 }).ok) return NextResponse.json({ error: "That is a lot of uploads at once — try again shortly." }, { status: 429 });

  const admitted = await readBoundedMultipart(request, MAX_UPLOAD_BODY_BYTES);
  if (!admitted.ok) return NextResponse.json({ error: admitted.status === 413 ? "The multipart upload is over the 41 MiB request cap." : "The body must be valid multipart form data." }, { status: admitted.status });
  const files = admitted.form.getAll("files").filter((f): f is File => f instanceof File);
  if (!files.length) return NextResponse.json({ error: "No files were sent." }, { status: 400 });
  if (files.length > MAX_UPLOAD_FILES) return NextResponse.json({ error: `At most ${MAX_UPLOAD_FILES} files per message.` }, { status: 400 });

  for (const file of files) {
    if (file.size > MAX_UPLOAD_FILE_BYTES) return NextResponse.json({ error: `${file.name} is over the 10 MB cap.` }, { status: 413 });
    if (!ALLOWED.some(re => re.test(file.type))) return NextResponse.json({ error: `${file.name}: ${file.type || "unknown type"} is not an image or readable text this server accepts.` }, { status: 415 });
    if (!VISIBLE_NAME.test(file.name)) return NextResponse.json({ error: `${file.name}: the name carries characters this server refuses.` }, { status: 400 });
  }

  const refs: { id: string; name: string; mime: string; size: number }[] = [];
  const owned: string[] = [];
  try {
    const dir = await attachmentDirectory(workspaceId, true);
    for (const file of files) {
      const id = randomUUID();
      const dest = path.resolve(dir, id);
      if (!isAttachmentId(id) || !dest.startsWith(dir + path.sep)) throw new Error("Attachment path is outside workspace storage");
      // Never truncate or remove an existing file, even on an ID collision.
      const handle = await open(dest, "wx", 0o600);
      owned.push(dest); // includes this file if writing or closing fails midway
      try {
        await handle.writeFile(Buffer.from(await file.arrayBuffer()));
      } finally {
        await handle.close();
      }
      refs.push({ id, name: file.name, mime: file.type, size: file.size });
    }
  } catch {
    const cleanup = await Promise.allSettled(owned.map(file => unlink(file)));
    if (cleanup.some(item => item.status === "rejected")) console.error("Attachment batch cleanup needs operator attention.");
    return NextResponse.json({ error: "The attachment batch could not be stored." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, attachments: refs });
}

/** Read one stored file back, only for the workspace that uploaded it. */
export async function GET(request: NextRequest) {
  const access = await authorizeWorkspace("read");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { workspaceId } = access;
  const id = request.nextUrl.searchParams.get("id") ?? "";
  if (!isAttachmentId(id)) return NextResponse.json({ error: "Bad id." }, { status: 400 });
  const name = request.nextUrl.searchParams.get("name") ?? "";
  if (!/^[\w .()\-]{1,120}$/.test(name)) return NextResponse.json({ error: "Bad name." }, { status: 400 });
  try {
    const bytes = await readStoredAttachment(workspaceId, id);
    const ext = name.split(".").pop()?.toLowerCase() ?? "";
    const mime = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", txt: "text/plain", md: "text/plain", csv: "text/csv", json: "application/json", xml: "application/xml" }[ext] ?? "application/octet-stream";
    return new NextResponse(new Uint8Array(bytes), { headers: { "content-type": mime, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
  } catch {
    return NextResponse.json({ error: "That file is not in this workspace's storage." }, { status: 404 });
  }
}
