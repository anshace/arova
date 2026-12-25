import { test } from "node:test";
import assert from "node:assert/strict";
import { ATTACHMENT_OMISSION_KEY, attachmentOmissionNotice, attachmentRestoreNote, portableMessages } from "./portable-attachments.ts";

const fixture = {
  id: "original-message",
  content: "Preserve this text and its filename discussion.",
  metadata: { ordinary: { note: "Keep my metadata." }, provider: "local" },
  attachments: [{ id: "source-file-id", name: "notes.txt", mime: "text/plain", size: 12, url: "https://example.invalid/private", path: "/source/private" }],
};

test("portable full export preserves text and ordinary metadata but strips reusable references", () => {
  const before = JSON.stringify(fixture);
  const { messages, attachmentCoverage } = portableMessages([fixture]);
  assert.equal(messages[0].content, fixture.content);
  assert.deepEqual(messages[0].metadata.ordinary, fixture.metadata.ordinary);
  assert.equal(messages[0].metadata.provider, "local");
  assert.deepEqual(messages[0].attachments, []);
  assert.deepEqual(messages[0].metadata[ATTACHMENT_OMISSION_KEY], { reason: "bytes-not-in-json", count: 1, files: [{ name: "notes.txt", mime: "text/plain", size: 12 }] });
  assert.deepEqual(attachmentCoverage, { bytesIncluded: false, omittedReferences: 1, affectedMessages: 1 });
  const exported = JSON.stringify(messages);
  for (const forbidden of ["source-file-id", "https://example.invalid/private", "/source/private"]) assert.ok(!exported.includes(forbidden));
  assert.equal(JSON.stringify(fixture), before, "source rows are not mutated");
});

test("new export round trips through v1 importer with no active links or double-counting", () => {
  const exported = portableMessages([fixture]);
  const importRows = JSON.parse(JSON.stringify(exported.messages)) as Record<string, unknown>[];
  const restored = portableMessages(importRows);
  assert.deepEqual(restored, exported);
  assert.match(attachmentOmissionNotice(restored.messages[0].metadata) ?? "", /omitted 1 attachment reference/);
  assert.match(attachmentRestoreNote(restored.attachmentCoverage), /1 reference\(s\) across 1 message/);
});

test("legacy import with hostile and malformed refs keeps text but no IDs, paths, URLs or extras", () => {
  const legacy = {
    content: "Unchanged",
    metadata: { userData: { value: 7 } },
    attachments: [
      null,
      { id: "../../private", name: "../../private.env", mime: "file:///secret", size: -4, url: "https://secret.invalid", sourcePath: "/private/file" },
      { id: "x", name: "safe.md", mime: "text/markdown", size: 0, data: "raw bytes?" },
      { id: "x2", name: "https://example.invalid", mime: "home/agent", size: 99_999_999 },
    ],
  };
  const restored = portableMessages([legacy]);
  assert.equal(restored.messages[0].content, "Unchanged");
  assert.deepEqual(restored.messages[0].metadata.userData, { value: 7 });
  assert.deepEqual(restored.messages[0].attachments, []);
  assert.deepEqual(restored.messages[0].metadata[ATTACHMENT_OMISSION_KEY], { reason: "bytes-not-in-json", count: 4, files: [{}, {}, { name: "safe.md", mime: "text/markdown", size: 0 }, {}] });
  assert.equal(restored.attachmentCoverage.omittedReferences, 4);
  const output = JSON.stringify(restored);
  for (const forbidden of ["../../private", "secret.invalid", "/private/file", "raw bytes?", "home/agent", "https://example.invalid"]) assert.ok(!output.includes(forbidden));
});

test("preview is bounded and prior legitimate omissions are carried without losing exact counts", () => {
  const refs = Array.from({ length: 35 }, (_, i) => ({ id: `source-id-${i}`, name: `photo-${i}.png`, mime: "image/png", size: 20 }));
  const first = portableMessages([{ content: "old", attachments: refs }]);
  const omission = first.messages[0].metadata[ATTACHMENT_OMISSION_KEY] as { count: number; files: unknown[] };
  assert.equal(omission.count, 35);
  assert.equal(omission.files.length, 20);
  assert.deepEqual(portableMessages(first.messages), first);
  const again = portableMessages([{ ...first.messages[0], attachments: fixture.attachments }]);
  assert.equal(again.attachmentCoverage.omittedReferences, 36);
  assert.equal((again.messages[0].metadata[ATTACHMENT_OMISSION_KEY] as typeof omission).files.length, 20);
});

test("forged reserved metadata is sanitized and cannot make a short preview claim a huge count", () => {
  const forged = {
    content: "Keep",
    attachments: [],
    metadata: {
      other: 1,
      [ATTACHMENT_OMISSION_KEY]: {
        reason: "bytes-not-in-json", count: 999_999_999,
        files: [{ name: "/secret/path", mime: "https://private", size: 11, id: "reusable", url: "https://private" }],
      },
    },
  };
  const r = portableMessages([forged]);
  assert.equal(r.attachmentCoverage.omittedReferences, 1);
  assert.equal(r.messages[0].metadata.other, 1);
  assert.deepEqual(r.messages[0].metadata[ATTACHMENT_OMISSION_KEY], { reason: "bytes-not-in-json", count: 1, files: [{ size: 11 }] });
  assert.doesNotMatch(JSON.stringify(r), /reusable|secret\/path|https:\/\/private/);
});

test("attachments absent or null do not create omissions or alter ordinary metadata", () => {
  const r = portableMessages([{ content: "text only", metadata: { keep: "yes" }, attachments: null }, { content: "also text", metadata: null }]);
  assert.deepEqual(r.attachmentCoverage, { bytesIncluded: false, omittedReferences: 0, affectedMessages: 0 });
  assert.deepEqual(r.messages[0].metadata, { keep: "yes" });
  assert.deepEqual(r.messages[1].metadata, {});
  assert.equal(attachmentOmissionNotice(r.messages[0].metadata), null);
  assert.match(attachmentRestoreNote(r.attachmentCoverage), /not included/);
});
