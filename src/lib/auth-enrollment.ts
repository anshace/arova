/**
 * Exact, verified-email admission for new OIDC identities when REQUIRE_SIGNIN is enabled.
 * Existing issuer+subject memberships are authoritative; an environment edit is never a role
 * change or reactivation. No provider claim or configured address is printed by diagnostics.
 */
type Env = Record<string, string | undefined>;
type BootstrapState = "missing" | "invalid" | "configured";

export type EnrollmentPolicy = {
  required: boolean;
  bootstrapEmail: string | null;
  bootstrap: BootstrapState;
  allowedEmails: string[];
  invalidAllowedEmailCount: number;
};

function exactEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  // No domain selectors, wildcards or display names. OIDC verification is still required.
  if (email.length > 320 || !/^[^\s@,*?<>]+@[^\s@,*?<>]+\.[^\s@,*?<>]+$/.test(email)) return null;
  return email;
}

export function loadEnrollmentPolicy(env: Env): EnrollmentPolicy {
  const bootstrapRaw = env.AUTH_BOOTSTRAP_OWNER_EMAIL?.trim();
  const bootstrapEmail = exactEmail(bootstrapRaw);
  const bootstrap: BootstrapState = !bootstrapRaw ? "missing" : bootstrapEmail ? "configured" : "invalid";
  const entries = (env.AUTH_ALLOWED_SIGNIN_EMAILS ?? "").split(",").map(value => value.trim()).filter(Boolean);
  const valid = entries.map(exactEmail);
  return {
    required: env.REQUIRE_SIGNIN === "1",
    bootstrapEmail,
    bootstrap,
    allowedEmails: [...new Set(valid.filter((value): value is string => value !== null))],
    invalidAllowedEmailCount: valid.filter(value => value === null).length,
  };
}

/** Non-secret shape for Doctor/readiness; never return addresses from this function. */
export function enrollmentDiagnostics(env: Env) {
  const policy = loadEnrollmentPolicy(env);
  return { required: policy.required, bootstrap: policy.bootstrap, allowedEmailCount: policy.allowedEmails.length, invalidAllowedEmailCount: policy.invalidAllowedEmailCount };
}

/** Check the original, signed claims, not a truncated/display email or an unverified string. */
export function verifiedEnrollmentEmail(claims: Record<string, unknown>): string | null {
  return claims.email_verified === true ? exactEmail(claims.email) : null;
}

export type EnrollmentAttempt = { policy: EnrollmentPolicy; verifiedEmail: string | null };

export function canBootstrapOwner(attempt: EnrollmentAttempt): boolean {
  return attempt.policy.bootstrap === "configured" && attempt.verifiedEmail !== null && attempt.verifiedEmail === attempt.policy.bootstrapEmail;
}

export function canEnrollOperator(attempt: EnrollmentAttempt): boolean {
  return attempt.policy.invalidAllowedEmailCount === 0 && attempt.verifiedEmail !== null && attempt.policy.allowedEmails.includes(attempt.verifiedEmail);
}
