import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import { approvalExportEvidence, approvalExportSelection } from "./approval-export.ts";
import { ARGUMENTS_HASH_LENGTH, ARGUMENTS_HASH_PATTERN, MODEL_ACTION_APPROVAL_TARGET, REAPPROVAL_REQUIRED } from "./approval-hash-version.ts";
import type { ApprovalState } from "./approval-state.ts";

const now = new Date("2026-11-23T12:00:00.000Z");
const eligible: ApprovalState & { id: string; approvalSnapshotMs: number; actionableAtSnapshot: boolean } = {
  id: "fixture",
  status: "PENDING",
  detail: "Fixture approval",
  consumedAt: null,
  expiresAt: new Date(now.getTime() + 1),
  argumentsHash: "v2:" + "a".repeat(64),
  target: MODEL_ACTION_APPROVAL_TARGET,
  approvalSnapshotMs: now.getTime(),
  actionableAtSnapshot: true,
};

test("approval JSON snapshot preserves raw stored status while deriving effective state and true actionable rows", () => {
  const rows = [
    eligible,
    { ...eligible, id: "exact-expiry", expiresAt: now, actionableAtSnapshot: false },
    { ...eligible, id: "expired", expiresAt: new Date(now.getTime() - 1000), actionableAtSnapshot: false },
    { ...eligible, id: "consumed", consumedAt: now, actionableAtSnapshot: false },
    { ...eligible, id: "legacy", argumentsHash: "a".repeat(64), actionableAtSnapshot: false },
    { ...eligible, id: "target", target: "different-action", actionableAtSnapshot: false },
    { ...eligible, id: "sample", detail: "Sample approval fixture", actionableAtSnapshot: false },
    { ...eligible, id: "approved", status: "APPROVED", consumedAt: now, actionableAtSnapshot: false },
    { ...eligible, id: "rejected", status: "REJECTED", expiresAt: now, actionableAtSnapshot: false },
  ];
  const before = structuredClone(rows);
  const result = approvalExportEvidence(rows);
  assert.deepEqual(rows, before, "export never mutates stored history");
  assert.deepEqual(result.approvalEvidence, { checkedAt: now.toISOString(), scope: "exported-approval-rows" });
  assert.deepEqual(result.approvals.map(r => r.status), rows.map(r=>r.status));
  assert.deepEqual(result.approvals.map(r => r.effectiveStatus), ["PENDING", "EXPIRED", "EXPIRED", "CONSUMED", REAPPROVAL_REQUIRED, REAPPROVAL_REQUIRED, "PENDING", "APPROVED", "REJECTED"]);
  assert.deepEqual(result.approvals.map(r=>r.actionableAtSnapshot), [true,false,false,false,false,false,false,false,false]);
  assert.ok(!Object.hasOwn(result.approvals[0], "approvalSnapshotMs"), "internal numeric clock not leaked");
  assert.equal(result.approvals[0].argumentsHash, eligible.argumentsHash, "legacy row fields preserved");
});

test("snapshot cannot fabricate actionability on sample, wrong SQL predicate, invalid or mixed clocks", () => {
  const samples = [{ ...eligible, detail: "Sample approval fixture", actionableAtSnapshot: true }, { ...eligible, actionableAtSnapshot: false }, { ...eligible, argumentsHash: "", actionableAtSnapshot: true }];
  assert.deepEqual(approvalExportEvidence(samples).approvals.map(r=>r.actionableAtSnapshot), [false,false,false]);
  assert.throws(() => approvalExportEvidence([{ ...eligible, approvalSnapshotMs: NaN }]), /snapshot could not be established/);
  assert.throws(() => approvalExportEvidence([eligible, { ...eligible, approvalSnapshotMs: now.getTime() + 1 }]), /snapshot could not be established/);
  assert.deepEqual(approvalExportEvidence([]), { approvalEvidence: { checkedAt: null, scope: "exported-approval-rows" }, approvals: [] });
});

test("export SELECT uses the same database statement-time precision and real actionable SQL binding predicate", () => {
  const selection = approvalExportSelection("fixture-workspace");
  const dialect = new PgDialect();
  const clock = dialect.sqlToQuery(selection.approvalSnapshotMs);
  const actionable = dialect.sqlToQuery(selection.actionableAtSnapshot);
  assert.match(clock.sql, /date_trunc\('milliseconds', statement_timestamp\(\)\)/);
  assert.match(actionable.sql, /date_trunc\('milliseconds', statement_timestamp\(\)\)/);
  assert.match(actionable.sql, /consumed_at.*is null/i);
  assert.match(actionable.sql, /expires_at.*>/i);
  assert.match(actionable.sql, /not like/i);
  for (const value of ["fixture-workspace", "PENDING", MODEL_ACTION_APPROVAL_TARGET, ARGUMENTS_HASH_PATTERN, ARGUMENTS_HASH_LENGTH, "Sample approval%"]) assert.ok(actionable.params.includes(value), String(value));
});
