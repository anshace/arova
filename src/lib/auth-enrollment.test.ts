import { test } from "node:test";
import assert from "node:assert/strict";
import { canBootstrapOwner, canEnrollOperator, enrollmentDiagnostics, loadEnrollmentPolicy, verifiedEnrollmentEmail } from "./auth-enrollment.ts";

test("production enrollment accepts exact normalized verified emails; no wildcard or unverified claims", () => {
  const policy = loadEnrollmentPolicy({ REQUIRE_SIGNIN: "1", AUTH_BOOTSTRAP_OWNER_EMAIL: " Owner@Example.invalid ", AUTH_ALLOWED_SIGNIN_EMAILS: "member@example.invalid, second@example.invalid" });
  const owner = verifiedEnrollmentEmail({ email: "OWNER@example.invalid", email_verified: true });
  const member = verifiedEnrollmentEmail({ email: "MEMBER@example.invalid", email_verified: true });
  assert.equal(canBootstrapOwner({ policy, verifiedEmail: owner }), true);
  assert.equal(canEnrollOperator({ policy, verifiedEmail: member }), true);
  assert.equal(canBootstrapOwner({ policy, verifiedEmail: member }), false);
  assert.equal(canEnrollOperator({ policy, verifiedEmail: owner }), false, "bootstrap is not a blanket membership grant");
  for (const claims of [{ email: "member@example.invalid" }, { email: "member@example.invalid", email_verified: "true" }, { email: "member@example.invalid", email_verified: false }]) assert.equal(verifiedEnrollmentEmail(claims), null);
  for (const candidate of ["other@example.invalid", "member@sub.example.invalid", "member@example.invalid.evil", null]) {
    assert.equal(canEnrollOperator({ policy, verifiedEmail: candidate }), false);
  }
});

test("missing or invalid enrollment settings close new admission; diagnostics contain no addresses", () => {
  const env = { REQUIRE_SIGNIN: "1", AUTH_BOOTSTRAP_OWNER_EMAIL: "*@example.invalid", AUTH_ALLOWED_SIGNIN_EMAILS: "allowed@example.invalid, *@example.invalid" };
  const policy = loadEnrollmentPolicy(env);
  assert.deepEqual(enrollmentDiagnostics(env), { required: true, bootstrap: "invalid", allowedEmailCount: 1, invalidAllowedEmailCount: 1 });
  assert.equal(canBootstrapOwner({ policy, verifiedEmail: "owner@example.invalid" }), false);
  assert.equal(canEnrollOperator({ policy, verifiedEmail: "allowed@example.invalid" }), false, "a malformed list is not partially applied");
  assert.ok(!JSON.stringify(enrollmentDiagnostics(env)).includes("example.invalid"));
  const missing = loadEnrollmentPolicy({ REQUIRE_SIGNIN: "1" });
  assert.equal(canBootstrapOwner({ policy: missing, verifiedEmail: "owner@example.invalid" }), false);
  assert.equal(canEnrollOperator({ policy: missing, verifiedEmail: "owner@example.invalid" }), false);
});
