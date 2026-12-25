/**
 * Read-only attachment integrity preflight. Enable via docker-compose.attachments.yml or
 * run manually after restoring attachment bytes into a verified directory. No DB writes,
 * secrets, filenames, paths, or file bodies are emitted.
 */
import { config } from "dotenv";
import { Client, type QueryResult } from "pg";
import path from "node:path";
import {
  ATTACHMENT_PAGE_SIZE, ATTACHMENT_PAGE_SQL, attachmentFailures, attachmentSummary,
  checkAttachmentRows, verifyAttachmentRoot, type AttachmentRow,
} from "../src/lib/attachment-integrity.ts";

config({ path: ".env.local", quiet: true });
config({ path: ".env", quiet: true });

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("attachments:check — DATABASE_URL is required; no checks performed.");
  process.exit(2);
}

const root = path.join(process.cwd(), ".data", "attachments");
let client: Client | undefined;
let databaseFailed = false;
try {
  await verifyAttachmentRoot(root);
  // A malformed DSN can throw from the constructor. Keep its details inside this redaction boundary.
  client = new Client({ connectionString: url, connectionTimeoutMillis: 5000, statement_timeout: 30000 });
  // A disconnected idle client emits an error outside the query promise. Never log the raw error.
  client.on("error", () => { databaseFailed = true; });
  await client.connect();
  let cursor: string | null = null;
  const summary = attachmentSummary();
  while (true) {
    const result: QueryResult<AttachmentRow> = await client.query<AttachmentRow>(ATTACHMENT_PAGE_SQL, [cursor, ATTACHMENT_PAGE_SIZE]);
    if (result.rows.length === 0) break;
    await checkAttachmentRows(root, result.rows, summary);
    const next: string = result.rows[result.rows.length - 1].id;
    if (cursor === next) throw new Error("Attachment scan did not advance");
    cursor = next;
  }
  if (databaseFailed) throw new Error("Attachment DB connection interrupted");
  const { rows, checked, valid, invalid, missing, mismatch, unreadable } = summary;
  console.log(`attachments:check — rows=${rows}, refs=${checked}, valid=${valid}, invalid=${invalid}, missing=${missing}, sizeMismatch=${mismatch}, unreadable=${unreadable}`);
  if (attachmentFailures(summary)) {
    console.error("attachments:check — refusing startup. Restore the referenced bytes from a verified backup; see docs/ATTACHMENT-STORAGE.md.");
    process.exitCode = 1;
  } else {
    console.log("attachments:check — referenced file sizes and paths verified (not a content checksum).");
  }
} catch {
  console.error("attachments:check — could not verify the attachment directory or database. Keep the old container and backups; see docs/ATTACHMENT-STORAGE.md.");
  process.exitCode = 2;
} finally {
  if (client) await client.end().catch(() => {});
}
