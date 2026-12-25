/**
 * JSON exports cannot carry attachment bytes: files belong to a workspace's private storage.
 * Preserve bounded descriptive evidence, never a reusable storage ID, URL, path, or active ref.
 * This module is pure and safe to use in the exporter, legacy importer, and reader.
 */
export const ATTACHMENT_OMISSION_KEY = "arovaAttachmentOmission";
const REASON = "bytes-not-in-json" as const;
const MAX_PREVIEW = 20;
const MAX_SIZE = 10 * 1024 * 1024;
const VISIBLE_NAME = /^[\w .()\-]{1,120}$/;
const SAFE_MIME = /^(?:image\/(?:png|jpeg|webp|gif)|text\/[a-z0-9][a-z0-9.+-]{0,60}|application\/(?:json|csv|xml))$/i;

export type OmittedAttachment = { name?: string; mime?: string; size?: number };
export type AttachmentOmission = { reason: typeof REASON; count: number; files: OmittedAttachment[] };
export type AttachmentCoverage = { bytesIncluded: false; omittedReferences: number; affectedMessages: number };

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function descriptor(value: unknown): OmittedAttachment {
  const row = record(value);
  const { name, mime, size } = row;
  return {
    ...(typeof name === "string" && VISIBLE_NAME.test(name) && name.trim() !== "" && name.trim() !== "." && name.trim() !== ".." ? { name } : {}),
    ...(typeof mime === "string" && mime.length <= 80 && SAFE_MIME.test(mime) ? { mime } : {}),
    ...(typeof size === "number" && Number.isSafeInteger(size) && size >= 0 && size <= MAX_SIZE ? { size } : {}),
  };
}

/** Older portable records may already contain omissions. Re-sanitize those descriptors on every
 * import/export; use the declared count beyond the preview only when the preview was full. */
function previousOmission(metadata: unknown): AttachmentOmission | null {
  const raw = record(record(metadata)[ATTACHMENT_OMISSION_KEY]);
  if (raw.reason !== REASON || !Array.isArray(raw.files) || !raw.files.length) return null;
  const files = raw.files.slice(0, MAX_PREVIEW).map(descriptor);
  const count = raw.files.length >= MAX_PREVIEW && typeof raw.count === "number" && Number.isSafeInteger(raw.count) && raw.count >= raw.files.length
    ? raw.count : raw.files.length;
  return { reason: REASON, count, files };
}

const addCount = (a: number, b: number): number => Math.min(Number.MAX_SAFE_INTEGER, a + b);

export function portableMessages<T extends Record<string, unknown>>(rows: readonly T[]): {
  messages: (Omit<T, "attachments" | "metadata"> & { attachments: []; metadata: Record<string, unknown> })[];
  attachmentCoverage: AttachmentCoverage;
} {
  const attachmentCoverage: AttachmentCoverage = { bytesIncluded: false, omittedReferences: 0, affectedMessages: 0 };
  const messages = rows.map(row => {
    const refs = Array.isArray(row.attachments) ? row.attachments : [];
    const earlier = previousOmission(row.metadata);
    const count = addCount(earlier?.count ?? 0, refs.length);
    const metadata = { ...record(row.metadata) };
    // This key is reserved for portable attachment metadata. Do not copy arbitrary nested fields.
    delete metadata[ATTACHMENT_OMISSION_KEY];
    if (count) {
      const previous = earlier?.files ?? [];
      const files = [...previous, ...refs.slice(0, Math.max(0, MAX_PREVIEW - previous.length)).map(descriptor)];
      metadata[ATTACHMENT_OMISSION_KEY] = { reason: REASON, count, files } satisfies AttachmentOmission;
      attachmentCoverage.omittedReferences = addCount(attachmentCoverage.omittedReferences, count);
      attachmentCoverage.affectedMessages++;
    }
    // [] rather than the old storage references: even a v1 reader cannot mistake these for bytes.
    const attachments: [] = [];
    return { ...row, attachments, metadata };
  });
  return { messages, attachmentCoverage };
}

/** A persistent message hint, not a file link. Counts refer to references, not unique files. */
export function attachmentOmissionNotice(metadata: unknown): string | null {
  const omission = previousOmission(metadata);
  return omission ? `JSON restore omitted ${omission.count} attachment reference(s); no file bytes were restored. Re-upload the files to use them.` : null;
}

export function attachmentRestoreNote(coverage: AttachmentCoverage): string {
  return coverage.omittedReferences > 0
    ? `Attachment bytes are not in JSON. ${coverage.omittedReferences} reference(s) across ${coverage.affectedMessages} message(s) were marked omitted; re-upload files separately.`
    : "Attachment bytes are not included in JSON workspace exports.";
}
