import { test } from "node:test";
import assert from "node:assert/strict";
import { decideSignInMembership } from "./auth-membership.ts";
import { loadEnrollmentPolicy } from "./auth-enrollment.ts";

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

const production = loadEnrollmentPolicy({ REQUIRE_SIGNIN: "1", AUTH_BOOTSTRAP_OWNER_EMAIL: "owner@example.invalid", AUTH_ALLOWED_SIGNIN_EMAILS: "operator@example.invalid" });
const attempt = (verifiedEmail: string | null) => ({ policy: production, verifiedEmail });

test("production first owner requires deliberate bootstrap and subsequent members require explicit enrollment", () => {
  assert.deepEqual(decideSignInMembership(undefined, 0, attempt("owner@example.invalid")), { ok: true, role: "owner", write: "insert" });
  assert.equal(decideSignInMembership(undefined, 0, attempt("operator@example.invalid")).ok, false);
  assert.equal(decideSignInMembership(undefined, 0, attempt(null)).ok, false);
  assert.deepEqual(decideSignInMembership(undefined, 1, attempt("operator@example.invalid")), { ok: true, role: "member", write: "insert" });
  assert.equal(decideSignInMembership(undefined, 1, attempt("owner@example.invalid")).ok, false);
  assert.equal(decideSignInMembership(undefined, 1, attempt("unlisted@example.invalid")).ok, false);
  assert.equal(decideSignInMembership(undefined, 1, attempt(null)).ok, false);
});

test("existing production memberships keep their role regardless of claims, missing config or ownerless recovery", () => {
  const absent = { policy: loadEnrollmentPolicy({ REQUIRE_SIGNIN: "1" }), verifiedEmail: null };
  for (const role of ["owner", "operator", "viewer", "member"]) {
    assert.deepEqual(decideSignInMembership({ role, removedAt: null }, 1, absent), { ok: true, role, write: "none" });
    assert.deepEqual(decideSignInMembership({ role, removedAt: null }, 0, attempt("owner@example.invalid")), { ok: true, role, write: "none" });
  }
});

test("new enrollment allowlists and bootstrap cannot restore a removed production member", () => {
  for (const ownerCount of [0, 1]) {
    for (const email of ["operator@example.invalid", "owner@example.invalid"]) {
      const result = decideSignInMembership({ role: "operator", removedAt: new Date() }, ownerCount, attempt(email));
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /access.*removed/i);
    }
  }
});
