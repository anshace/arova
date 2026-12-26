// Test-only proof that an encrypted credential survives the disposable archive/restore.
// Uses fictional values, a generated fixture key and the application crypto helper.
// No provider is configured or invoked; restored DB is queried in a read-only transaction.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import pg from "pg";
import { decryptSecret, encryptSecret, hasCredentialKey } from "../../src/lib/credentials.ts";

const mode = process.argv[2];
assert.ok(mode === "seed" || mode === "verify");
const address = new URL(process.env.AROVA_VAULT_RECOVERY_DATABASE_URL ?? "postgresql://invalid");
assert.equal(address.protocol, "postgresql:");
assert.equal(address.hostname, "db");
assert.equal(address.username, "arova");
assert.equal(address.password, "arova_smoke_fixture");
assert.equal(address.pathname, mode === "seed" ? "/arova" : "/arova_restore_fixture");
assert.equal(address.search, "");
assert.equal(address.hash, "");
const key = process.env.AROVA_QA_VAULT_KEY;
assert.ok(hasCredentialKey(key), "missing generated fixture key");
const id = "ca000000-0000-4000-8000-000000000006";
const workspace = "ca000000-0000-4000-8000-000000000001";
const fictional = "arova-recovery-fixture-not-a-real-credential";
const pool = new pg.Pool({ connectionString: address.href, max: 1, connectionTimeoutMillis: 5000, statement_timeout: 9000 });
let client;
try {
  client = await pool.connect();
  await client.query(mode === "seed" ? "BEGIN" : "BEGIN READ ONLY");
  const guard = await client.query("select count(*)::int as count from workspaces where id=$1 and name='Deployment smoke fixture' and paused_at is not null", [workspace]);
  assert.equal(guard.rows[0].count, 1, "refusing non-fixture workspace");
  const jobs = await client.query("select count(*)::int as count from jobs");
  assert.equal(jobs.rows[0].count, 0, "refusing nonempty queue");
  if (mode === "seed") {
    const existing = await client.query("select count(*)::int as count from credentials");
    assert.equal(existing.rows[0].count, 0, "refusing database with existing credentials");
    await client.query("insert into credentials(id,workspace_id,kind,label,envelope) values ($1,$2,'api','synthetic recovery fixture',$3)",
      [id, workspace, encryptSecret(fictional, key)]);
  }
  const found = await client.query("select envelope from credentials where id=$1 and workspace_id=$2 and label='synthetic recovery fixture'", [id, workspace]);
  assert.equal(found.rowCount, 1);
  const envelope = found.rows[0].envelope;
  assert.ok(typeof envelope === "string" && envelope.startsWith("v1:"), "expected authenticated envelope");
  assert.ok(!envelope.includes(fictional), "plaintext must not be stored");
  assert.ok(decryptSecret(envelope, key) === fictional, "fixture ciphertext did not decrypt");
  const wrongKey = (key[0] === "0" ? "1" : "0") + key.slice(1);
  assert.throws(() => decryptSecret(envelope, wrongKey));
  assert.throws(() => decryptSecret(envelope, undefined));
  await client.query("COMMIT");
  // Only the ciphertext digest is compared between isolated source and recovery databases.
  console.log(createHash("sha256").update(envelope).digest("hex"));
} catch (error) {
  if (client) await client.query("ROLLBACK").catch(() => {});
  // Do not print key material, encrypted values, DB parameters or raw database errors.
  console.error("Synthetic vault recovery fixture refused:", error?.name ?? "Error");
  process.exitCode = 1;
} finally {
  client?.release();
  await pool.end();
}
