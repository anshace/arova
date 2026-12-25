# Required-sign-in enrollment

Arova's deployment keeps its one-workspace, signed-in identity model. A configured OIDC provider authenticates a person; it does not, by itself, authorize that person to join the workspace.

## Configure a new production deployment

With your trusted OIDC provider already configured, set these **server-side** values in the app environment (and restart):

```dotenv
REQUIRE_SIGNIN=1
AUTH_BOOTSTRAP_OWNER_EMAIL=owner@example.invalid
AUTH_ALLOWED_SIGNIN_EMAILS=operator@example.invalid,another@example.invalid
```

Replace the example addresses with exact real addresses in your private environment, not in a committed file. The OIDC issuer must mint a signed ID token with the person's matching email and the boolean claim `email_verified: true`. Addresses are normalized case-insensitively. There is no domain wildcard, substring, or unverified-email fallback. Providers that omit a verified-email claim cannot enroll a new identity in this mode. An invalid allowlist is refused rather than being partially applied.

- **Fresh owner:** only `AUTH_BOOTSTRAP_OWNER_EMAIL` can bootstrap the first owner if no active owner exists. The bootstrap admission is serialized with other sign-ins, so concurrent sign-in requests cannot both found new owners or workspaces. Once a workspace has an owner, the bootstrap setting alone does not let another issuer+subject identity join. Prefer clearing the bootstrap setting after successful initial enrollment; existing owners continue to sign in.
- **New operators:** only explicitly listed, verified emails may join the existing owned workspace. Empty `AUTH_ALLOWED_SIGNIN_EMAILS` closes new member enrollment. A new member joins as an operator, never an owner. You can clear an allowed address after its identity has enrolled; existing membership remains active.
- **Existing people:** active memberships continue to sign in by their verified issuer+subject identity even if the claim email changes, the issuer omits `email_verified`, or these enrollment settings are absent. Their stored role is preserved. Changes to the allowlist are not role changes or revocations.
- **Removed people:** an allowlist or bootstrap change cannot restore a removed identity in required-sign-in mode. To revoke an existing member, use the owner’s people-management removal action, which ends sessions. Readmission needs an explicit, reviewed membership process; this setting is not that process.
- **Ownerless old deployments:** an existing active operator/viewer keeps their role instead of being automatically promoted at sign-in. A deliberately configured, verified bootstrap identity without membership may restore an unambiguous occupied ownerless workspace; multiple occupied ownerless workspaces refuse this automatic selection. Recover a missing owner through explicit administrative action when the intended bootstrap user already has a different active role.

A fresh required-sign-in server with missing bootstrap configuration refuses new sign-in with an actionable configuration message; this does not invalidate the sessions or active memberships of an existing deployment. The diagnostics expose only configuration presence/validity and allowlist counts, not email addresses.

Provider code and ID-token verification still occur before the database admission transaction. A denied identity does not create a user, workspace, membership, session, or sign-in audit record. A successful identity, membership and session are persisted together.

## Optional local demo

Without `REQUIRE_SIGNIN=1`, the old anonymous cookie demo and automatic first-owner/member enrollment are kept for compatibility. This is not a safe public deployment. Do not rely on the local demo setting to restrict people.

No schema migration is needed for this enrollment gate. It uses the existing users, memberships, sessions and workspaces tables, and a short transaction-scoped PostgreSQL advisory lock. Existing data is not rewritten. Keep the provider sign-in and backup practices appropriate for your deployment. Test the configured identity provider and authorization on a staging database before exposing it publicly.
