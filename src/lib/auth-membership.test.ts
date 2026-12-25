import { test } from "node:test";
import assert from "node:assert/strict";
import { decideSignInMembership } from "./auth-membership.ts";

test("a removed membership cannot be renewed, including in an ownerless workspace", () => {
  const removedAt = new Date("2026-01-01T00:00:00.000Z");
  for (const role of ["owner", "operator", "viewer", "member"]) {
    for (const ownerCount of [0, 1]) {
      const decision = decideSignInMembership({ role, removedAt }, ownerCount);
      assert.equal(decision.ok, false);
      if (!decision.ok) assert.match(decision.error, /access.*removed/i);
    }
  }
});

test("active membership keeps its stored role and needs no write", () => {
  for (const role of ["owner", "operator", "viewer", "member"]) {
    assert.deepEqual(decideSignInMembership({ role, removedAt: null }, 1), { ok: true, role, write: "none" });
  }
});

test("a genuinely new identity follows the existing enrollment policy", () => {
  assert.deepEqual(decideSignInMembership(undefined, 0), { ok: true, role: "owner", write: "insert" });
  assert.deepEqual(decideSignInMembership(undefined, 1), { ok: true, role: "member", write: "insert" });
});

test("ownerless-workspace recovery preserves its active-member-only boundary", () => {
  assert.deepEqual(decideSignInMembership({ role: "member", removedAt: null }, 0), { ok: true, role: "owner", write: "promote" });
});

test("an unknown stored role refuses sign-in instead of inventing permissions", () => {
  assert.equal(decideSignInMembership({ role: "unexpected", removedAt: null }, 0).ok, false);
  assert.equal(decideSignInMembership({ role: "unexpected", removedAt: null }, 1).ok, false);
});
