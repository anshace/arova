/**
 * Execution providers.
 *
 * `unconfigured` refuses everything. `local-os` wraps a command with Anthropic's
 * `@anthropic-ai/sandbox-runtime` on this host: no Docker, no image, no VM, no GUI. It is a
 * process boundary on the host kernel, so it is honest about what it cannot do: no desktop,
 * no stream, no snapshot, no takeover. A command failure is a refusal, never a pretend result.
 *
 * The settings are built here, server-side, and never come from the model or the browser.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { WslSandboxProvider } from "./sandbox-wsl.ts";
import { captureRunnerOutput, formatSandboxOutput, type SandboxRunnerResult } from "./sandbox-output.ts";

export type SandboxState = "CREATING" | "READY" | "STARTING" | "ACTIVE" | "IDLE" | "PAUSING" | "PAUSED" | "STOPPING" | "STOPPED" | "ERROR" | "DESTROYING" | "DESTROYED";
export type SandboxCapabilities = {
  graphical: boolean;
  pty: boolean;
  snapshots: boolean;
  takeover: boolean;
  persistentHome: boolean;
  multiScreen: boolean;
};
export type Command = { type: "browser" | "computer"; action: string; input?: Record<string, unknown> };
export interface SandboxProvider {
  readonly name: string;
  readonly capabilities: SandboxCapabilities;
  create(input: { workspaceId: string; agentId: string }): Promise<{ id: string; status: SandboxState }>;
  get(id: string): Promise<{ id: string; status: SandboxState }>;
  start(id: string): Promise<void>;
  pause(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  destroy(id: string): Promise<void>;
  execute(id: string, command: Command): Promise<{ output: string }>;
  browser(id: string): Promise<{ url: string }>;
  stream(id: string): Promise<{ url: string }>;
}

export const UNCONFIGURED_CAPABILITIES: SandboxCapabilities = {
  graphical: false, pty: false, snapshots: false, takeover: false, persistentHome: false, multiScreen: false,
};
export const LOCAL_OS_CAPABILITIES: SandboxCapabilities = {
  graphical: false, pty: true, snapshots: false, takeover: false, persistentHome: true, multiScreen: false,
};

/** A safe, explicit no-op provider for development without container infrastructure. */
export class UnconfiguredSandboxProvider implements SandboxProvider {
  readonly name = "unconfigured";
  readonly capabilities = UNCONFIGURED_CAPABILITIES;
  private readonly reason: string;
  constructor(reason = "Computer runtime is not configured. Set AROVA_SANDBOX_PROVIDER=wsl or =local-os on the server, or configure another provider.") { this.reason = reason; }
  private unavailable(): never { throw new Error(this.reason); }
  async create(_input: { workspaceId: string; agentId: string }): Promise<{ id: string; status: SandboxState }> { return this.unavailable(); }
  async get(_id: string): Promise<{ id: string; status: SandboxState }> { return this.unavailable(); }
  async start(_id: string): Promise<void> { return this.unavailable(); }
  async pause(_id: string): Promise<void> { return this.unavailable(); }
  async stop(_id: string): Promise<void> { return this.unavailable(); }
  async destroy(_id: string): Promise<void> { return this.unavailable(); }
  async execute(_id: string, _command: Command): Promise<{ output: string }> { return this.unavailable(); }
  async browser(_id: string): Promise<{ url: string }> { return this.unavailable(); }
  async stream(_id: string): Promise<{ url: string }> { return this.unavailable(); }
}

export type SrtSettings = {
  network: { allowedDomains: string[]; deniedDomains: string[] };
  filesystem: { denyRead: string[]; allowWrite: string[]; denyWrite: string[] };
};

const safeId = (id: string): string => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error("Invalid agent id for a sandbox workspace.");
  return id;
};

// Bound operator configuration before splitting it or handing serialized settings to the
// upstream process. These are local defense-in-depth limits, not domain syntax rules.
const MAX_ALLOWLIST_INPUT_LENGTH = 65_536;
const MAX_ALLOWLIST_ENTRIES = 128;
const MAX_ALLOWLIST_ENTRY_LENGTH = 512;
class SandboxConfigurationError extends Error {}

function checkedAllowedDomains(domains: readonly string[]): string[] {
  if (domains.length > MAX_ALLOWLIST_ENTRIES) throw new SandboxConfigurationError("The local OS sandbox allowlist is limited to 128 entries.");
  if (domains.some(domain => typeof domain !== "string" || domain.length > MAX_ALLOWLIST_ENTRY_LENGTH)) {
    throw new SandboxConfigurationError("Each local OS sandbox allowlist entry must be a string no longer than 512 characters.");
  }
  return [...domains];
}

export function parseAllowedDomains(raw: string | undefined): string[] {
  if (raw !== undefined && raw.length > MAX_ALLOWLIST_INPUT_LENGTH) {
    throw new SandboxConfigurationError("The local OS sandbox allowlist input is limited to 65,536 characters.");
  }
  return checkedAllowedDomains((raw ?? "").split(/[,\s]+/).map(s => s.trim()).filter(Boolean));
}

/**
 * The settings the CLI receives. Write is allow-only; the project's env files are denied by
 * absolute path because the command's cwd is the workspace, not the project root. Network is
 * allow-only and starts empty: a command that needs a host must be given one by the operator.
 */
export function buildSrtSettings(input: { workspace: string; projectRoot?: string; allowedDomains?: string[]; platform?: NodeJS.Platform }): SrtSettings {
  const allowedDomains = checkedAllowedDomains(input.allowedDomains ?? []);
  const projectRoot = input.projectRoot ?? process.cwd();
  // On Windows the credential stores are already protected: either the profile read grant excludes
  // them, or the profile is unreadable because no grant exists. Denying them here makes the runtime
  // rewrite the profile root's DACL and walk the entire tree, which takes minutes to hours.
  const homeDenies = (input.platform ?? process.platform) === "win32"
    ? []
    : ["~/.ssh", "~/.aws", "~/.config/gcloud", "~/.azure"];
  const denyRead = [
    ...homeDenies,
    ".env", ".env.local",
    path.join(projectRoot, ".env"), path.join(projectRoot, ".env.local"),
  ];
  return {
    network: { allowedDomains, deniedDomains: [] },
    filesystem: {
      denyRead,
      allowWrite: [input.workspace],
      denyWrite: [".env", ".env.local"],
    },
  };
}

/**
 * Where a seat's workspace lives. On Windows it is outside the user profile: with the profile read
 * grant skipped (the install this app recommends) the sandbox account cannot traverse the user's
 * profile, and the runtime reports a workspace inside it as a mapped drive and refuses.
 */
export function defaultSandboxRoot(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return path.join(env.PUBLIC || "C:\\Users\\Public", "arova", "sandboxes");
  return path.join(process.cwd(), ".arova", "sandboxes");
}

export type SrtRunner = (bin: string, args: string[], opts: { cwd: string; timeoutMs: number }) => Promise<SandboxRunnerResult>;

const defaultRunner: SrtRunner = (bin, args, opts) => new Promise(resolve => {
  const child = spawn(bin, args, { cwd: opts.cwd, windowsHide: true, env: { ...process.env } });
  const capture = captureRunnerOutput(child.stdout, child.stderr);
  let timeoutDiagnostic = "";
  const timer = setTimeout(() => {
    timeoutDiagnostic = `(timed out after ${opts.timeoutMs}ms)`;
    try {
      if (process.platform === "win32" && child.pid) spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
      else child.kill("SIGKILL");
    } catch { /* best effort; the close event still resolves */ }
  }, opts.timeoutMs);
  child.on("error", error => { clearTimeout(timer); resolve(capture(null, timeoutDiagnostic, error.message)); });
  child.on("close", code => { clearTimeout(timer); resolve(capture(timeoutDiagnostic ? null : code, timeoutDiagnostic)); });
});

/** Resolve the native host's JS entry without depending on a .cmd shim or executing discovery. */
function resolveSrtCli(): string {
  const explicit = process.env.AROVA_SRT_CLI;
  if (explicit && existsSync(explicit)) return explicit;
  const cli = path.join("node_modules", "@anthropic-ai", "sandbox-runtime", "dist", "cli.js");
  const pinned = path.join(process.cwd(), "sandbox-host", cli);
  if (existsSync(pinned)) return pinned;
  // Compatibility for an existing native installation that has not migrated its root package yet.
  const legacy = path.join(process.cwd(), cli);
  if (existsSync(legacy)) return legacy;
  throw new Error("Local OS sandbox needs @anthropic-ai/sandbox-runtime on the native server host. Run `npm ci --prefix sandbox-host`, restart, or set AROVA_SRT_CLI to the installed vendor dist/cli.js. On Windows follow the one-time provisioning instructions in the Local OS sandbox guide.");
}

export type LocalOsOptions = {
  root?: string;
  projectRoot?: string;
  allowedDomains?: string[];
  timeoutMs?: number;
  cliPath?: string;
  runner?: SrtRunner;
};

export class LocalOsSandboxProvider implements SandboxProvider {
  readonly name = "local-os";
  readonly capabilities = LOCAL_OS_CAPABILITIES;
  private readonly root: string;
  private readonly projectRoot: string;
  private readonly allowedDomains: string[];
  private readonly timeoutMs: number;
  private readonly cliPath: string | null;
  private readonly runner: SrtRunner;

  constructor(options: LocalOsOptions = {}) {
    this.root = options.root ?? defaultSandboxRoot();
    this.projectRoot = options.projectRoot ?? process.cwd();
    this.allowedDomains = checkedAllowedDomains(options.allowedDomains ?? []);
    // initialize() runs the runtime's own WFP probe, which has a 30 s budget and can retry; a
    // shorter cap kills setup and reports only "timed out" instead of the runtime's typed refusal.
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.cliPath = options.cliPath ?? null;
    this.runner = options.runner ?? defaultRunner;
  }

  workspace(id: string): string {
    return path.join(this.root, safeId(id));
  }

  private settingsPath(id: string): string {
    return path.join(this.workspace(id), "srt-settings.json");
  }

  private async ensure(id: string): Promise<string> {
    const workspace = this.workspace(id);
    const settings = buildSrtSettings({ workspace, projectRoot: this.projectRoot, allowedDomains: this.allowedDomains });
    await mkdir(workspace, { recursive: true });
    await writeFile(this.settingsPath(id), JSON.stringify(settings, null, 2), "utf8");
    return workspace;
  }

  async create(input: { workspaceId: string; agentId: string }): Promise<{ id: string; status: SandboxState }> {
    await this.ensure(input.agentId);
    return { id: input.agentId, status: "READY" };
  }

  async get(id: string): Promise<{ id: string; status: SandboxState }> {
    return { id, status: existsSync(this.workspace(id)) ? "READY" : "STOPPED" };
  }

  async start(id: string): Promise<void> { await this.ensure(id); }
  async pause(): Promise<void> { /* no memory snapshot; the process is not running between commands */ }
  async stop(): Promise<void> { /* no persistent process */ }
  async destroy(id: string): Promise<void> { await rm(this.workspace(id), { recursive: true, force: true }); }

  async execute(id: string, command: Command): Promise<{ output: string }> {
    if (command.type !== "computer" || command.action !== "exec") throw new Error("The local OS sandbox runs shell commands only; it has no browser or desktop stream.");
    const raw = typeof command.input?.command === "string" ? command.input.command.trim() : "";
    if (!raw) throw new Error("A sandbox command is required.");
    if (raw.length > 2000) throw new Error("The sandbox command is longer than 2,000 characters.");
    const workspace = await this.ensure(id);
    const cli = this.cliPath ?? resolveSrtCli();
    const result = await this.runner(process.execPath, [cli, "--settings", this.settingsPath(id), "-c", raw], { cwd: workspace, timeoutMs: this.timeoutMs });
    const output = formatSandboxOutput(result);
    if (result.code !== 0) throw new Error(output.replace(/^Error:\s*/i, "") || `The sandbox exited with code ${result.code}.`);
    return { output: output || "(no output)" };
  }

  async browser(): Promise<{ url: string }> { throw new Error("The local OS sandbox has no GUI browser stream. Use a desktop provider for view/takeover."); }
  async stream(): Promise<{ url: string }> { throw new Error("The local OS sandbox has no GUI stream. Use a desktop provider for view/takeover."); }
}

/** Opt-in: no provider runs commands on the host unless AROVA_SANDBOX_PROVIDER says so. */
export function providerFromEnv(env: Record<string, string | undefined> = process.env): SandboxProvider {
  const kind = (env.AROVA_SANDBOX_PROVIDER ?? "").trim().toLowerCase();
  if (kind === "wsl" || kind === "wsl-bwrap") {
    return new WslSandboxProvider({
      root: env.AROVA_SANDBOX_ROOT,
      timeoutMs: Number(env.AROVA_SANDBOX_TIMEOUT_MS) || undefined,
    });
  }
  if (kind === "local-os" || kind === "local") {
    try {
      return new LocalOsSandboxProvider({
        root: env.AROVA_SANDBOX_ROOT,
        allowedDomains: parseAllowedDomains(env.AROVA_SANDBOX_ALLOWED_DOMAINS),
        timeoutMs: Number(env.AROVA_SANDBOX_TIMEOUT_MS) || undefined,
      });
    } catch (error) {
      if (error instanceof SandboxConfigurationError) return new UnconfiguredSandboxProvider(`Local OS sandbox configuration refused: ${error.message}`);
      throw error;
    }
  }
  return new UnconfiguredSandboxProvider();
}

export const sandboxProvider: SandboxProvider = providerFromEnv();
