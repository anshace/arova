import { access, lstat } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";

/** Bound both query results and serialized attachment metadata; normal turns carry at most four refs. */
export const ATTACHMENT_PAGE_SIZE = 128;
export const ATTACHMENT_PAGE_SQL = `
  SELECT id::text AS id, workspace_id::text AS "workspaceId",
    CASE WHEN jsonb_typeof(attachments) = 'array' AND octet_length(attachments::text) <= 16384
      THEN CASE WHEN jsonb_array_length(attachments) <= 4 THEN attachments ELSE NULL END
      ELSE NULL END AS refs
  FROM public.messages
  WHERE attachments IS NOT NULL AND attachments <> '[]'::jsonb
    AND ($1::uuid IS NULL OR id > $1::uuid)
  ORDER BY messages.id
  LIMIT $2
`;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxSize = 10 * 1024 * 1024;

export type AttachmentRow = { id: string; workspaceId: string; refs: unknown };
export type AttachmentSummary = {
  rows: number; checked: number; valid: number; invalid: number; missing: number; mismatch: number; unreadable: number;
};

export const attachmentSummary = (): AttachmentSummary => ({ rows: 0, checked: 0, valid: 0, invalid: 0, missing: 0, mismatch: 0, unreadable: 0 });
export const attachmentFailures = (s: AttachmentSummary) => s.invalid + s.missing + s.mismatch + s.unreadable;

function isRef(ref: unknown): ref is { id: string; size: number } {
  if (ref === null || typeof ref !== "object" || Array.isArray(ref)) return false;
  const { id, size } = ref as Record<string, unknown>;
  return typeof id === "string" && uuid.test(id) && typeof size === "number" &&
    Number.isInteger(size) && size >= 0 && size <= maxSize;
}

/** Refuse a missing, non-directory, or symlink root; a migrated mount must already exist. */
export async function verifyAttachmentRoot(root: string) {
  if (!(await lstat(root)).isDirectory()) throw new Error("Attachment root is not a directory");
  await access(root, constants.R_OK | constants.X_OK);
}

/**
 * Validate metadata before assembling paths. Reject symlink workspace directories and files,
 * and compare sizes without reading file contents. A missing file is not repaired or deleted.
 * Run against a quiescent workspace during upgrade; no file contents, paths or IDs are logged.
 */
export async function checkAttachmentRows(root: string, rows: readonly AttachmentRow[], s = attachmentSummary()): Promise<AttachmentSummary> {
  for (const row of rows) {
    s.rows++;
    if (!uuid.test(row.workspaceId) || !Array.isArray(row.refs) || row.refs.length === 0 || row.refs.length > 4) {
      s.invalid++;
      continue;
    }
    for (const ref of row.refs) {
      s.checked++;
      if (!isRef(ref)) { s.invalid++; continue; }
      try {
        const workspaceDir = path.join(root, row.workspaceId);
        if (!(await lstat(workspaceDir)).isDirectory()) { s.invalid++; continue; }
        const file = path.join(workspaceDir, ref.id);
        const info = await lstat(file);
        if (!info.isFile()) { s.invalid++; continue; }
        if (info.size !== ref.size) { s.mismatch++; continue; }
        await access(file, constants.R_OK);
        s.valid++;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") s.missing++;
        else s.unreadable++;
      }
    }
  }
  return s;
}
