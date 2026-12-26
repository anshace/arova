# Synthetic PostgreSQL identity and restore smoke

The [disposable deployment smoke](../.github/workflows/deployment-smoke.yml) runs
`scripts/fixtures/auth-postgres-smoke.mjs` with a separate empty PostgreSQL database and a
loopback-only production Next.js process configured to require sign-in. It uses fictional test
identities that enter the actual post-verification admission transaction. No external issuer,
real accounts, tokens or application records are used; vendor sign-in remains a staging check.

The cases verify:

- Two concurrent first-owner attempts through separate server sessions leave one workspace,
  active owner and session. The harness sees **both** backend PIDs waiting on the application
  lock before releasing them.
- Two self-demotions serialize and cannot remove the last active owner.
- Removal racing an attempted new sign-in revokes the target workspace's sessions. A
  removed identity cannot re-enter merely because its email is still allowlisted.
- Real HTTP board, import and export endpoints refuse anonymous, viewer and stale-context
  operations where appropriate. Owners see governance data without exposing it to viewers.
- A late synthetic restore failure rolls back data, membership and workspace. A successful
  restore leaves a separate, paused workspace with dormant routines and no imported jobs.
- Competing explicit workspace switches rotate only one token, preserve the selected browser
  session's absolute expiry and refuse old credentials and stale source context.
- Authorized synthetic media reads, viewer upload refusal, cross-workspace file refusal, and
  portable export attachment-omission markers without copying storage IDs or bytes.
- Overlapping real Slack, Telegram, normalized email and inbox HTTP requests admit one job per
  identified event and workspace. Invalid/foreign/refused inputs enqueue nothing. Missing IDs
  remain distinct where allowed; legacy rows stay unchanged. Injected late SQL persistence
  failures roll back jobs, messages and receipts; a same-ID retry admits only once. All fixture
  workspaces are paused and no connector delivery or model call runs.

After `npm ci` and `npm run build` as described in [agent acceptance](AGENT-ACCEPTANCE.md),
this can also run against a **new empty disposable PostgreSQL 17 database**:

```sh
AROVA_AUTH_ACCEPTANCE_DATABASE_URL=postgresql://arova:arova_smoke_fixture@127.0.0.1:5432/arova_auth_acceptance \
  node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test scripts/fixtures/auth-postgres-smoke.mjs
```

Use the port of your isolated test database. The script refuses another database name or an
existing schema and never resets or connects to a deployment. This supplements, rather than
replaces, real OIDC, intended infrastructure, and the broader release checklist.

## Configured loopback issuer

The same disposable deployment job creates a **separate empty** `arova_oidc_acceptance`
database and a one-day synthetic HTTPS certificate pinned only in the fixture's child
Node process. `scripts/fixtures/oidc-loopback-smoke.mjs` starts a built application with
required sign-in and the loopback issuer. It exercises discovery, strict client and
redirect matching, S256 PKCE and one-use codes, state/nonce and signed-token expiry
refusal, first owner and allowlisted member admission, overlapping signing keys followed
by old-key retirement, server-side sign-out and membership revocation. No global TLS
verification bypass, external issuer, model/provider credential or existing database
is used. It supplements the post-verification native database tests above.

The CI certificate and database are destroyed with the test project's disposable
resources. Passing this test does **not** establish compatibility with the intended
identity provider or deployment, the availability or rotation procedure for real
operational keys, or GitHub Dependency Review permissions. Those remain separate
release checks.
