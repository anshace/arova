import { decryptSecret, encryptSecret, hasCredentialKey } from "./credentials.ts";

// Text-column envelope, deliberately distinct from any https URL stored by older versions.
// Public metadata is only the hostname and the existing path-presence indicator.
const PREFIX = "arova-webhook-v1:";
const CIPHERTEXT = /^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/;
type Label = { host: string; hasPath: boolean };

function labelFor(raw: string): Label | null {
  try {
    const url = new URL(raw);
    return { host: url.hostname, hasPath: Boolean(url.pathname && url.pathname !== "/") };
  } catch {
    return null;
  }
}

function formatted(label: Label) {
  return label.host + (label.hasPath ? "/…" : "");
}

function parseStored(stored: string): (Label & { envelope: string }) | null {
  if (!stored.startsWith(PREFIX)) return null;
  const match = stored.slice(PREFIX.length).match(/^([01]):([^:]+):(.*)$/);
  if (!match || !CIPHERTEXT.test(match[3])) return null;
  try {
    const host = decodeURIComponent(match[2]);
    const url = new URL(`https://${host}`);
    // A host label must not contain user info, a port, path, query or fragment. Even a corrupted
    // database envelope must never cause the redaction path to return more than a host.
    if (url.hostname !== host || url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash) return null;
    return { host, hasPath: match[1] === "1", envelope: match[3] };
  } catch {
    return null;
  }
}

/**
 * Use the existing vault key for new webhook URLs. Refuse an invalid configured key and refuse
 * missing keys on a sign-in-required deployment. Preserve the unconfigured local-demo contract.
 * Old plaintext rows remain readable during an explicit, separately planned migration.
 */
export function sealWebhookTarget(raw: string, key: string | undefined, requireEncryption: boolean): string {
  const label = labelFor(raw);
  if (!label?.host) throw new Error("The webhook target is not a valid URL.");
  if (hasCredentialKey(key)) {
    return `${PREFIX}${label.hasPath ? "1" : "0"}:${encodeURIComponent(label.host)}:${encryptSecret(raw, key)}`;
  }
  if (requireEncryption || key) throw new Error("Set CREDENTIAL_ENCRYPTION_KEY (32 bytes, hex) before saving webhook URLs with this server configuration.");
  return raw;
}

/** The browser, audit and export can display public metadata without decrypting the URL. */
export function redactStoredChannelTarget(stored: string): string {
  if (!stored.startsWith(PREFIX)) {
    const label = labelFor(stored);
    return label?.host ? formatted(label) : "invalid target";
  }
  const parsed = parseStored(stored);
  return parsed ? formatted(parsed) : "invalid encrypted target";
}

/** Open the stored destination only immediately before a real outbound delivery. */
export function openWebhookTarget(stored: string, key: string | undefined): { ok: true; target: string } | { ok: false; error: string } {
  if (!stored.startsWith(PREFIX)) return { ok: true, target: stored }; // legacy compatibility
  const parsed = parseStored(stored);
  const refused = { ok: false as const, error: "The encrypted webhook target could not be opened. Check the channel configuration and CREDENTIAL_ENCRYPTION_KEY." };
  if (!parsed || !hasCredentialKey(key)) return refused;
  try {
    const target = decryptSecret(parsed.envelope, key);
    const label = labelFor(target);
    if (!label || label.host !== parsed.host || label.hasPath !== parsed.hasPath) return refused;
    return { ok: true, target };
  } catch {
    return refused;
  }
}
