import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { attachmentFailures, attachmentSummary, checkAttachmentRows, verifyAttachmentRoot } from "./attachment-integrity.ts";

const w = "a1000000-0000-4000-8000-000000000001";
const w2 = "a1000000-0000-4000-8000-000000000002";
const id = "a2000000-0000-4000-8000-000000000001";
const id2 = "a2000000-0000-4000-8000-000000000002";
const row = (refs: unknown, workspaceId = w) => ({ id: "fixture", workspaceId, refs });

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "arova-attachments-test-"));
  await mkdir(path.join(root, w));
  await writeFile(path.join(root, w, id), "abc");
  return root;
}

test("root is required and a symlink is not a storage root", async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await verifyAttachmentRoot(root);
  await assert.rejects(verifyAttachmentRoot(path.join(root, "absent")));
  await assert.rejects(verifyAttachmentRoot(path.join(root, w, id)));
  const link = path.join(root, "linked-root");
  try { await symlink(path.join(root, w), link, "dir"); }
  catch (error) {
    if (["EPERM", "EACCES", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) { t.skip("Runner does not allow symlinks"); return; }
    throw error;
  }
  await assert.rejects(verifyAttachmentRoot(link));
});

test("valid references and empty files are counted across pages", async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, w, id2), "");
  const s = attachmentSummary();
  await checkAttachmentRows(root, [row([{ id, size: 3 }])], s);
  await checkAttachmentRows(root, [row([{ id: id2, size: 0 }, { id, size: 3 }])], s);
  assert.deepEqual(s, { rows: 2, checked: 3, valid: 3, invalid: 0, missing: 0, mismatch: 0, unreadable: 0 });
  assert.equal(attachmentFailures(s), 0);
});

test("missing files, wrong sizes and missing workspace dirs fail without changing bytes", async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const s = await checkAttachmentRows(root, [row([{ id, size: 9 }, { id: id2, size: 3 }]), row([{ id, size: 3 }], w2)]);
  assert.equal(s.mismatch, 1);
  assert.equal(s.missing, 2);
  assert.equal(attachmentFailures(s), 3);
  const valid = await checkAttachmentRows(root, [row([{ id, size: 3 }])]);
  assert.equal(valid.valid, 1);
});

test("rejects traversal, malformed and oversized refs before filesystem lookup", async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const s = await checkAttachmentRows(root, [
    row([{ id: "../outside", size: 1 }, { id, size: -1 }, { id, size: 10 * 1024 * 1024 + 1 }, {}]),
    row(null), row([{ id, size: 3 }], "../outside"), row(Array(5).fill({ id, size: 3 })),
  ]);
  assert.equal(s.invalid, 7);
  assert.equal(s.valid, 0);
});

test("refuses symlink files or workspace dirs instead of following them", async t => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  try {
    await symlink(path.join(root, w, id), path.join(root, w, id2), "file");
    await symlink(path.join(root, w), path.join(root, w2), "dir");
  } catch (error) {
    if (["EPERM", "EACCES", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) { t.skip("Runner does not allow symlinks"); return; }
    throw error;
  }
  const s = await checkAttachmentRows(root, [row([{ id: id2, size: 3 }]), row([{ id, size: 3 }], w2)]);
  assert.equal(s.invalid, 2);
  assert.equal(s.valid, 0);
});
