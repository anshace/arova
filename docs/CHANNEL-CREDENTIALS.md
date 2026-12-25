# Webhook credential storage

Generic webhook, Slack incoming webhook and Teams webhook URLs are credentials. For **new** channels, Arova uses the existing vault's AES-256-GCM key (`CREDENTIAL_ENCRYPTION_KEY`, 32 bytes represented as hex) to protect the entire URL in the existing `channels.target` text column. Only the hostname and a path-presence flag are left as display metadata; the board, audit and export do not decrypt or return the credential. Delivery opens the authenticated envelope just before applying the existing outbound URL policy.

- With `REQUIRE_SIGNIN=1`, configure the vault key in the app and worker before registering new webhook URLs. Missing or malformed keys refuse new registration rather than storing a production credential as plaintext.
- In the optional local demo (no required sign-in and no vault key), the existing plaintext behavior is preserved for compatibility. A configured valid key encrypts new demo targets too; a malformed configured key refuses.
- Previously saved plaintext webhook URLs still work. These rows are **not** silently migrated, and existing outbound delivery remains compatible. The new format requires no database schema change.
- The app and every worker handling delivery must retain the same vault key. Missing or incorrect keys and malformed encrypted rows refuse delivery without attempting DNS or HTTP. Do not regenerate or lose the key: other vault credentials depend on it too. Back it up separately from the database.

## Existing installations

Before calling an existing installation production-ready, complete an explicit, reviewed migration of legacy plaintext destinations. Back up the database and vault key securely; in a maintenance window, use a transaction or a reviewed administrative migration to seal only legacy webhook/Slack/Teams targets with the same helper and update the existing rows without changing channel IDs or inbound token URLs. Verify a staged rehearsal using synthetic data first. No migration runs automatically on startup or on a read. Never print URLs or keys in logs, chat, or migration output; report aggregate row counts.

## Remaining inbound-token work

Generic inbound channel URLs still use their existing copyable bearer token. Unlike newer triggers, legacy channel tokens are stored directly and displayed by the channel UI. A separate change must introduce one-time display/rotation and digest verification while retaining existing URLs through a deliberate transition. The outbound destination protection here does not claim to solve that issue or to secure historical backups. Treat channel URLs and tokens as sensitive and do not expose the app as a public multi-tenant service until admission, token migration and deployment security are reviewed.
