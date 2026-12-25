import { test } from "node:test";
import assert from "node:assert/strict";
import { approvalRefreshDelay, effectiveApprovalStatus, type ApprovalState } from "./approval-state.ts";

const now = new Date("2026-12-25T13:00:00Z");
const row = (over: Partial<ApprovalState> = {}): ApprovalState => ({ status: "PENDING", expiresAt: "2026-12-25T13:00:01Z", consumedAt: null, argumentsHash: "v2:" + "a".repeat(64), target: "model_action", ...over });

test("pending approval is actionable only strictly before its expiry", () => {
  assert.equal(effectiveApprovalStatus(row(), now), "PENDING");
  assert.equal(effectiveApprovalStatus(row({ expiresAt: now }), now), "EXPIRED");
  assert.equal(effectiveApprovalStatus(row({ expiresAt: "2026-12-25T12:59:59Z" }), now), "EXPIRED");
  assert.equal(effectiveApprovalStatus(row({ expiresAt: "invalid" }), now), "EXPIRED");
});

test("recorded decisions remain history regardless of expiry", () => {
  for (const status of ["APPROVED", "REJECTED"]) {
    assert.equal(effectiveApprovalStatus(row({ status, expiresAt: now, consumedAt: now }), now), status);
  }
  assert.equal(effectiveApprovalStatus(row({ consumedAt: now }), now), "CONSUMED");
});

test("legacy pending rows require fresh approval without rewriting consumed, resolved, expired or sample history", () => {
  const weak = { argumentsHash: "a".repeat(64) };
  assert.equal(effectiveApprovalStatus(row(weak), now), "REAPPROVAL_REQUIRED");
  assert.equal(effectiveApprovalStatus(row({ argumentsHash: "" }), now), "REAPPROVAL_REQUIRED");
  assert.equal(effectiveApprovalStatus(row({ target: "unknown" }), now), "REAPPROVAL_REQUIRED");
  assert.equal(effectiveApprovalStatus(row({ ...weak, status: "APPROVED" }), now), "APPROVED");
  assert.equal(effectiveApprovalStatus(row({ ...weak, status: "REJECTED" }), now), "REJECTED");
  assert.equal(effectiveApprovalStatus(row({ ...weak, consumedAt: now }), now), "CONSUMED");
  assert.equal(effectiveApprovalStatus(row({ ...weak, expiresAt: now }), now), "EXPIRED");
  assert.equal(effectiveApprovalStatus(row({ ...weak, detail: "Sample approval fixture" }), now), "PENDING");
});

test("the refresh is measured on the server clock and skips absent or invalid deadlines", () => {
  assert.equal(approvalRefreshDelay(now.getTime(), now.getTime() + 1000), 1050);
  assert.equal(approvalRefreshDelay(now.getTime(), null), null);
  assert.equal(approvalRefreshDelay(now.getTime(), now.getTime()), null);
  assert.equal(approvalRefreshDelay(undefined, now.getTime()), null);
  assert.equal(approvalRefreshDelay(now.getTime(), NaN), null);
});
