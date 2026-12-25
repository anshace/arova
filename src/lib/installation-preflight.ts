/**
 * Installation readiness inventory. Pure: consumes only supplied environment values and returns
 * static labels/check instructions. A configured prerequisite is never evidence of a live provider.
 */
import { loadAuthProviders } from "./auth-providers.ts";
import { enrollmentDiagnostics } from "./auth-enrollment.ts";
import { evalGateThreshold } from "./eval-gate-config.ts";
import { hasCredentialKey } from "./credentials.ts";
import { apiKeyFor, loadProfiles, resolveForAgent, type Env, type ProviderProfile } from "./model-gateway.ts";
import { loadSearchProfile } from "./web-search.ts";
import { workerEnabled } from "./worker-config.ts";
import { QueueWorkerConfigError, readQueueWorkerConfig } from "./queue-worker-config.ts";

export type SetupState = "not-configured" | "incomplete" | "configured-unverified" | "disabled" | "runtime-only";
export type SetupItem = { id: string; state: SetupState; blocker: boolean; nextCheck: string };
export type DoctorReport = {
  kind: "arova-installation-doctor";
  version: 1;
  scope: "configuration-only";
  runtimeVerified: false;
  blockers: number;
  checks: SetupItem[];
};

const configured = "configured-unverified" as const;
const absent = "not-configured" as const;
const present = (value: string | undefined): SetupState => value?.trim() ? configured : absent;
const paired = (a: string | undefined, b: string | undefined): SetupState => a?.trim() && b?.trim() ? configured : a?.trim() || b?.trim() ? "incomplete" : absent;

/** Inspect scheme only; a syntactically valid URI still does not prove connection or auth. */
function parseUrl(value: string | undefined, protocols: readonly string[]): URL | null {
  try {
    const url = new URL(value ?? "");
    return protocols.includes(url.protocol) ? url : null;
  } catch { return null; }
}

function urlState(value: string | undefined, protocols: readonly string[]): SetupState {
  if (!value?.trim()) return absent;
  return parseUrl(value, protocols) ? configured : "incomplete";
}

/** A complete profile is syntactic evidence only, never provider reachability or authentication. */
function modelConfigComplete(profile: ProviderProfile, env: Env): boolean {
  return Boolean(profile.configured && apiKeyFor(profile.name, env)?.trim() && profile.model.trim() && parseUrl(profile.base, ["https:", "http:"]));
}

/** Enrollment is configuration-only: there may already be an owner in the database. */
function enrollmentChecks(env: Env): SetupItem[] {
  const { required, bootstrap, allowedEmailCount, invalidAllowedEmailCount } = enrollmentDiagnostics(env);
  if (!required) return [
    { id: "owner-bootstrap", state: "disabled", blocker: false, nextCheck: "Required sign-in is off; first-owner admission is not enforced in demo mode." },
    { id: "operator-enroll", state: "disabled", blocker: false, nextCheck: "Required sign-in is off; new-operator admission is not enforced in demo mode." },
  ];
  const ownerState = bootstrap === "configured" ? configured : bootstrap === "invalid" ? "incomplete" : absent;
  const operatorState = invalidAllowedEmailCount > 0 ? "incomplete" : allowedEmailCount > 0 ? configured : absent;
  const ownerNext = bootstrap === "configured"
    ? "A syntactically valid bootstrap address is configured; verify first-owner admission only on a fresh or ownerless test installation."
    : "Set a valid exact AUTH_BOOTSTRAP_OWNER_EMAIL before first-owner sign-in on a fresh or ownerless installation. Existing owner membership is not checked here.";
  const counts = `${allowedEmailCount} valid unique addresses; ${invalidAllowedEmailCount} invalid entries. `;
  const operatorNext = invalidAllowedEmailCount > 0
    ? counts + "Correct AUTH_ALLOWED_SIGNIN_EMAILS; invalid entries prevent new-operator admission. Existing memberships are not checked here."
    : allowedEmailCount > 0
      ? counts + "Verify new-operator admission and denial of an unlisted identity using controlled test accounts."
      : counts + "No new operators are allowlisted; keep this empty if enrollment is intentionally closed. Existing memberships are not checked here.";
  return [
    { id: "owner-bootstrap", state: ownerState, blocker: false, nextCheck: ownerNext },
    { id: "operator-enroll", state: operatorState, blocker: false, nextCheck: operatorNext },
  ];
}

/** The Compose worker profile is opt-in. Validate its config without claiming the worker is live. */
function queueConfigCheck(env: Env): SetupItem {
  try {
    readQueueWorkerConfig(env);
    return {
      id: "queue-config", state: configured, blocker: false,
      nextCheck: "The durable queue worker's numeric settings are valid; verify a real worker heartbeat and a terminal queued job separately.",
    };
  } catch (error) {
    if (!(error instanceof QueueWorkerConfigError)) throw error;
    // This typed diagnostic contains only a static variable name, range and default, not its value.
    return {
      id: "queue-config", state: "incomplete", blocker: false,
      nextCheck: `${error.message} Correct it before starting the optional durable queue worker; worker startup is refused with invalid settings.`,
    };
  }
}

export function installationPreflight(env: Env): DoctorReport {
  const dbState = urlState(env.DATABASE_URL, ["postgres:", "postgresql:"]);
  const profiles = loadProfiles(env);
  const usableModelConfig = profiles.some(p => modelConfigComplete(p, env));
  const modelSelected = profiles.some(p => p.configured) || [env.PROVIDERS, env.XAI_API_KEY, env.OPENAI_API_KEY, env.XAI_BASE_URL, env.OPENAI_BASE_URL, env.XAI_MODEL, env.OPENAI_MODEL].some(value => Boolean(value?.trim()));
  const modelState = usableModelConfig ? configured : modelSelected ? "incomplete" : absent;
  // Runtime Auto selection takes the first raw-configured profile. A later complete profile
  // does not change which one Auto chooses; report that distinction without changing routing.
  const automaticProfile = resolveForAgent("auto", profiles);
  const autoState = automaticProfile.configured ? (modelConfigComplete(automaticProfile, env) ? configured : "incomplete") : absent;
  const autoNext = autoState === configured
    ? "Auto selects a syntactically complete profile; verify a harmless provider-backed reply. Connectivity, authentication and explicit seat selections are not checked."
    : autoState === "incomplete"
      ? "Auto selects the first configured profile even if incomplete. Correct that profile; a later complete profile alone does not override Auto selection."
      : "Auto has no configured provider and resolves to local replies, not a model-backed result. Configure a complete profile to use model replies.";

  const auth = loadAuthProviders(env);
  const usableSignInConfig = auth.providers.some(p => p.clientId.trim() && p.clientSecret.trim() && parseUrl(p.issuer, ["https:"]));
  const requiredSignIn = env.REQUIRE_SIGNIN === "1";
  const signInState = usableSignInConfig ? configured : auth.providers.length || auth.incomplete.length || requiredSignIn ? "incomplete" : absent;

  const search = loadSearchProfile(env);
  const searchUrl = parseUrl(search.endpoint, ["https:", "http:"]);
  const searchLocal = searchUrl ? ["localhost", "127.0.0.1", "::1"].includes(searchUrl.hostname.toLowerCase()) : false;
  const searchUrlAllowed = Boolean(searchUrl && (!searchLocal || search.allowLocal) && (searchUrl.protocol === "https:" || searchLocal));
  const searchState = search.configured && searchUrlAllowed ? configured : env.SEARCH_PROVIDER?.trim() || env.SEARCH_BASE_URL?.trim() || env.SEARCH_API_KEY?.trim() ? "incomplete" : absent;

  const vaultState = hasCredentialKey(env.CREDENTIAL_ENCRYPTION_KEY) ? configured : env.CREDENTIAL_ENCRYPTION_KEY ? "incomplete" : absent;
  const sandbox = (env.AROVA_SANDBOX_PROVIDER ?? "").trim().toLowerCase();
  let transcribeState = paired(env.TRANSCRIBE_BASE_URL, env.TRANSCRIBE_API_KEY);
  if (transcribeState === configured && !parseUrl(env.TRANSCRIBE_BASE_URL, ["https:", "http:"])) transcribeState = "incomplete";

  const checks: SetupItem[] = [
    { id: "database", state: dbState, blocker: dbState !== configured, nextCheck: "Set DATABASE_URL for a dedicated PostgreSQL database; then run db:check and verify its schema separately." },
    { id: "model", state: modelState, blocker: false, nextCheck: "Configure a built-in or custom Chat Completions profile. This inventory checks any syntactically complete profile, not the Auto choice; verify a harmless provider-backed reply." },
    { id: "model-auto", state: autoState, blocker: false, nextCheck: autoNext },
    { id: "eval-gate", state: evalGateThreshold(env.EVAL_GATE_MIN_PASS) === null ? "incomplete" : configured, blocker: false, nextCheck: "Set EVAL_GATE_MIN_PASS to a fraction from 0 to 1 (default 0.9). Run npm run evals -- --require-complete against an intended test installation; Doctor cannot verify suite coverage or model results." },
    { id: "sign-in", state: signInState, blocker: requiredSignIn && !usableSignInConfig, nextCheck: "Configure AUTH_PROVIDERS and the named OIDC client credentials/issuer; verify sign-in, membership and sign-out." },
    ...enrollmentChecks(env),
    { id: "vault", state: vaultState, blocker: false, nextCheck: "Use a 32-byte hexadecimal CREDENTIAL_ENCRYPTION_KEY shared by the app and delivery worker; test the intended integration." },
    { id: "routine-clock", state: workerEnabled(env) ? configured : "disabled", blocker: false, nextCheck: "Check for a recent in-process scheduler heartbeat in Automations → 24/7." },
    { id: "outside-clock", state: present(env.CRON_SECRET), blocker: false, nextCheck: "Configure an authenticated cron caller and check for a recent cron heartbeat." },
    queueConfigCheck(env),
    { id: "queue-worker", state: "runtime-only", blocker: false, nextCheck: "Confirm a live durable worker and a queued job reaching a terminal record." },
    { id: "search", state: searchState, blocker: false, nextCheck: "Configure the search provider and any required key/endpoint; verify actual results and their source ledger." },
    { id: "mcp", state: "runtime-only", blocker: false, nextCheck: "Discover an authorized seat server, then test a harmless read tool." },
    { id: "channels", state: "runtime-only", blocker: false, nextCheck: "Inspect the delivery ledger after an explicit test to a controlled destination." },
    { id: "sandbox", state: ["local-os", "local", "wsl", "wsl-bwrap"].includes(sandbox) ? configured : sandbox ? "incomplete" : absent, blocker: false, nextCheck: "Configure a supported sandbox and verify it with a harmless operator-run command." },
    { id: "push", state: paired(env.PUSH_VAPID_PUBLIC_KEY, env.PUSH_VAPID_PRIVATE_KEY), blocker: false, nextCheck: "Configure both VAPID keys, enable a test subscription and observe a delivery." },
    { id: "transcription", state: transcribeState, blocker: false, nextCheck: "Configure the transcription endpoint and API key; test a short recording." },
  ];
  return { kind: "arova-installation-doctor", version: 1, scope: "configuration-only", runtimeVerified: false, blockers: checks.filter(c => c.blocker).length, checks };
}
