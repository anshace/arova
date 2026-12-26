import { constants } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import path from "node:path";

// Uploads use lowercase UUIDs; workspace authorization returns PostgreSQL's canonical UUID.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isAttachmentId = (id: string) => uuid.test(id);

async function directory(dir: string, create: boolean) {
  if (create) {
    try { await mkdir(dir); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  if (!(await lstat(dir)).isDirectory()) throw new Error("Attachment storage directory unavailable");
  if (await realpath(dir) !== dir) throw new Error("Attachment storage directory unavailable");
}

/** The storage tree is service-owned. Check every directory (including existing mounts) before
 * using it, and refuse linked paths. This is not an isolation boundary against a local process
 * that already has concurrent write access to the service-owned directory. */
export async function attachmentDirectory(workspaceId: string, create = false) {
  if (!uuid.test(workspaceId)) throw new Error("Attachment workspace identifier unavailable");
  const data = path.join(await realpath(process.cwd()), ".data");
  await directory(data, create);
  const root = path.join(data, "attachments");
  await directory(root, create);
  const parent = path.resolve(root, workspaceId);
  if (!parent.startsWith(root + path.sep)) throw new Error("Attachment workspace is outside storage");
  await directory(parent, create);
  return parent;
}

/** Explicit lexical containment and regular-file checks, with no-follow on supporting systems. */
export async function readStoredAttachment(workspaceId: string, id: string) {
  if (!isAttachmentId(id)) throw new Error("Attachment identifier unavailable");
  const dir = await attachmentDirectory(workspaceId);
  const file = path.resolve(dir, id);
  if (!file.startsWith(dir + path.sep)) throw new Error("Attachment is outside workspace storage");
  if (!(await lstat(file)).isFile()) throw new Error("Attachment is not a regular file");
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!(await handle.stat()).isFile()) throw new Error("Attachment is not a regular file");
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}
