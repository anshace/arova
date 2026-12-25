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
- An explicit workspace switch rotates only the selected browser session, retains absolute
  expiry, and refuses old credentials and stale source context.

After `npm ci` and `npm run build` as described in [agent acceptance](AGENT-ACCEPTANCE.md),
this can also run against a **new empty disposable PostgreSQL 17 database**:

```sh
AROVA_AUTH_ACCEPTANCE_DATABASE_URL=postgresql://arova:arova_smoke_fixture@127.0.0.1:5432/arova_auth_acceptance \
  node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test scripts/fixtures/auth-postgres-smoke.mjs
```

Use the port of your isolated test database. The script refuses another database name or an
existing schema and never resets or connects to a deployment. This supplements, rather than
replaces, real OIDC, intended infrastructure, and the broader release checklist.
