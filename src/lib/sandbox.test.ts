import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalOsSandboxProvider, UnconfiguredSandboxProvider, buildSrtSettings, defaultSandboxRoot, parseAllowedDomains, providerFromEnv, type SrtRunner } from "./sandbox.ts";

const AGENT = "11111111-1111-4111-8111-111111111111";

test("the settings are allow-only, deny credentials by absolute path, and start with no network", () => {
  const settings = buildSrtSettings({ workspace: "/work/agent", projectRoot: "/app", allowedDomains: ["example.com"], platform: "linux" });
  assert.deepEqual(settings.network.allowedDomains, ["example.com"]);
  assert.deepEqual(settings.filesystem.allowWrite, ["/work/agent"]);
  assert.ok(settings.filesystem.denyRead.includes("~/.ssh"));
  assert.ok(settings.filesystem.denyRead.some(p => p.endsWith(".env.local")));
  assert.ok(settings.filesystem.denyWrite.includes(".env"));
});

test("on Windows the home denies are left to the profile grant, which already excludes them", () => {
  // A deny on ~/.ssh forces the runtime to rewrite the DACL on the profile root and walk the whole
  // tree (hours on a real machine). Without a profile read grant the profile is unreadable anyway;
  // with one, the grant itself excludes the credential stores. Project .env files are still denied.
  const windows = buildSrtSettings({ workspace: "C:\\work\\agent", projectRoot: "C:\\app", platform: "win32" });
  assert.equal(windows.filesystem.denyRead.some(p => p.startsWith("~")), false);
  assert.ok(windows.filesystem.denyRead.includes(".env"));
  assert.ok(windows.filesystem.denyRead.some(p => p.endsWith(".env.local")));
  const linux = buildSrtSettings({ workspace: "/work/agent", projectRoot: "/app", platform: "linux" });
  assert.ok(linux.filesystem.denyRead.includes("~/.ssh"), "a Linux home is readable by default, so it is denied there");
});

test("a Windows workspace is outside the user profile, which the sandbox account cannot read", () => {
  const publicDir = "C:\\Users\\Public";
  assert.equal(defaultSandboxRoot({ PUBLIC: publicDir }, "win32"), join(publicDir, "arova", "sandboxes"));
  assert.equal(defaultSandboxRoot({}, "linux"), join(process.cwd(), ".arova", "sandboxes"));
});

test("the allowlist parser accepts commas and whitespace and drops empties", () => {
  assert.deepEqual(parseAllowedDomains("a.com, b.com  c.com"), ["a.com", "b.com", "c.com"]);
  assert.deepEqual(parseAllowedDomains(undefined), []);
});

test("provider selection remains opt-in even when the allowlist is present", async () => {
  const provider = providerFromEnv({ AROVA_SANDBOX_ALLOWED_DOMAINS: "example.com" });
  assert.equal(provider.name, "unconfigured");
  await assert.rejects(() => provider.create({ workspaceId: "w", agentId: AGENT }), /not configured/i);
  assert.equal(providerFromEnv({ AROVA_SANDBOX_PROVIDER: "local-os", AROVA_SANDBOX_ALLOWED_DOMAINS: "*.example.com" }).name, "local-os");
});

test("operator allowlist preserves opaque formats and enforces its documented limits", () => {
  assert.deepEqual(parseAllowedDomains("*.example.com, example.com:443 [::1]"), ["*.example.com", "example.com:443", "[::1]"]);
  const entries = Array.from({ length: 128 }, (_, i) => `host-${i}.example.com`);
  assert.deepEqual(parseAllowedDomains(entries.join(",")), entries);
  assert.equal(parseAllowedDomains("a".repeat(512))[0]?.length, 512);
  assert.throws(() => parseAllowedDomains([...entries, "extra.example.com"].join(",")), /128 entries/i);
  assert.throws(() => parseAllowedDomains("a".repeat(513)), /512 characters/i);
  assert.throws(() => parseAllowedDomains(" ".repeat(65_537)), /65,536 characters/i);
});

test("oversized configured allowlists fail closed without echoing their values", async () => {
  const privateMarker = "private-marker-" + "x".repeat(510);
  const provider = providerFromEnv({
    AROVA_SANDBOX_PROVIDER: "local-os",
    AROVA_SANDBOX_ALLOWED_DOMAINS: privateMarker,
  });
  assert.equal(provider.name, "unconfigured");
  assert.equal(provider.capabilities.pty, false);
  await assert.rejects(() => provider.create({ workspaceId: "w", agentId: AGENT }),
    (error: unknown) => error instanceof Error && error.message.includes("512 characters") && !error.message.includes(privateMarker));
});

test("direct settings and provider construction enforce the same bounds", () => {
  assert.throws(() => buildSrtSettings({ workspace: "/work/agent", allowedDomains: Array(129).fill("example.com") }), /128 entries/i);
  assert.throws(() => buildSrtSettings({ workspace: "/work/agent", allowedDomains: ["a".repeat(513)] }), /512 characters/i);
  let invoked = false;
  assert.throws(() => new LocalOsSandboxProvider({
    allowedDomains: Array(129).fill("example.com"),
    runner: async () => { invoked = true; return { code: 0, stdout: "", stderr: "" }; },
  }), /128 entries/i);
  assert.equal(invoked, false);
});

test("local-os advertises shell/files but no GUI, snapshot or takeover", () => {
  const p = new LocalOsSandboxProvider({ cliPath: "/fake/cli.js", runner: async () => ({ code: 0, stdout: "", stderr: "" }) });
  assert.deepEqual(p.capabilities, { graphical: false, pty: true, snapshots: false, takeover: false, persistentHome: true, multiScreen: false });
});

test("create writes the settings and execute passes the command to srt, not a host shell", async () => {
  const root = mkdtempSync(join(tmpdir(), "arova-sandbox-"));
  const seen = { bin: "", args: [] as string[], cwd: "", timeoutMs: 0 };
  const runner: SrtRunner = async (bin, args, opts) => { seen.bin = bin; seen.args = args; seen.cwd = opts.cwd; seen.timeoutMs = opts.timeoutMs; return { code: 0, stdout: "hello", stderr: "" }; };
  try {
    const p = new LocalOsSandboxProvider({ root, projectRoot: "/app", allowedDomains: ["example.com"], cliPath: "/fake/cli.js", runner });
    const created = await p.create({ workspaceId: "w", agentId: AGENT });
    assert.equal(created.status, "READY");
    const settings = JSON.parse(readFileSync(join(root, AGENT, "srt-settings.json"), "utf8"));
    assert.deepEqual(settings.network.allowedDomains, ["example.com"]);
    const out = await p.execute(AGENT, { type: "computer", action: "exec", input: { command: "echo hi" } });
    assert.equal(out.output, "hello");
    assert.equal(seen.timeoutMs, 120_000, "the budget covers initialize's own probe");
    assert.equal(seen.bin, process.execPath);
    assert.ok(seen.args.includes("--settings"));
    assert.ok(seen.args.includes("-c"));
    assert.ok(seen.args.includes("echo hi"));
    assert.equal(seen.cwd, join(root, AGENT));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a huge command output is capped and says so", async () => {
  const root = mkdtempSync(join(tmpdir(), "arova-sandbox-"));
  try {
    const p = new LocalOsSandboxProvider({ root, cliPath: "/fake/cli.js", runner: async () => ({ code: 0, stdout: "x".repeat(25_000), stderr: "" }) });
    const out = await p.execute(AGENT, { type: "computer", action: "exec", input: { command: "yes" } });
    assert.match(out.output, /truncated at 20,000 characters of 25,000/);
    assert.ok(out.output.length < 21_000);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a non-zero srt exit is a refusal carrying its output", async () => {
  const root = mkdtempSync(join(tmpdir(), "arova-sandbox-"));
  try {
    const p = new LocalOsSandboxProvider({ root, cliPath: "/fake/cli.js", runner: async () => ({ code: 2, stdout: "", stderr: "Connection blocked by network allowlist" }) });
    await assert.rejects(() => p.execute(AGENT, { type: "computer", action: "exec", input: { command: "curl example.com" } }), /blocked by network allowlist/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("browser and stream refuse rather than invent a desktop", async () => {
  const p = new LocalOsSandboxProvider({ cliPath: "/fake/cli.js", runner: async () => ({ code: 0, stdout: "", stderr: "" }) });
  await assert.rejects(() => p.browser(), /no GUI browser stream/i);
  await assert.rejects(() => p.stream(), /no GUI stream/i);
});

test("an invalid agent id cannot escape the workspace root", async () => {
  const p = new LocalOsSandboxProvider({ cliPath: "/fake/cli.js", runner: async () => ({ code: 0, stdout: "", stderr: "" }) });
  await assert.rejects(() => p.create({ workspaceId: "w", agentId: "../../etc" }), /invalid agent id/i);
});

test("the unconfigured provider still refuses everything", async () => {
  const p = new UnconfiguredSandboxProvider();
  await assert.rejects(() => p.execute("x", { type: "computer", action: "exec" }), /not configured/i);
  assert.equal(p.capabilities.pty, false);
});

test("bounded local output tells the truth about dropped data and preserves the timeout refusal", async () => {
  const root = mkdtempSync(join(tmpdir(), "arova-sandbox-"));
  try {
    const p = new LocalOsSandboxProvider({
      root, cliPath: "/fake/cli.js", runner: async () => ({
        code: null, stdout: "x".repeat(20_000), stderr: "e".repeat(20_000),
        stdoutUnits: 81_000, stderrUnits: 50_000, diagnostic: "(timed out after 120000ms)",
      }),
    });
    await assert.rejects(() => p.execute(AGENT, { type: "computer", action: "exec", input: { command: "mock command" } }),
      (error: unknown) => error instanceof Error &&
        /output capture truncated/i.test(error.message) &&
        /stdout 81,000 and stderr 50,000 decoded UTF-16 units/i.test(error.message) &&
        /timed out after 120000ms/.test(error.message) && error.message.length < 21_000);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("local-os resolves the explicit CLI, pinned host package, then legacy root installation without executing a real runtime", async () => {
  const root = mkdtempSync(join(tmpdir(), "arova-sandbox-install-"));
  const priorCwd = process.cwd();
  const priorCli = process.env.AROVA_SRT_CLI;
  const explicit = join(root, "global-cli.js");
  const pinned = join(root, "sandbox-host", "node_modules", "@anthropic-ai", "sandbox-runtime", "dist", "cli.js");
  const legacy = join(root, "node_modules", "@anthropic-ai", "sandbox-runtime", "dist", "cli.js");
  try {
    mkdirSync(join(pinned, ".."), { recursive: true });
    mkdirSync(join(legacy, ".."), { recursive: true });
    for (const file of [explicit, pinned, legacy]) writeFileSync(file, "// inert CLI fixture, never executed");
    process.chdir(root);
    const resolved: string[] = [];
    const runner: SrtRunner = async (bin, args) => {
      assert.equal(bin, process.execPath);
      resolved.push(args[0]);
      return { code: 0, stdout: "fixture", stderr: "" };
    };
    const provider = new LocalOsSandboxProvider({ root: join(root, "workspaces"), runner });
    const command = { type: "computer", action: "exec", input: { command: "mock command" } } as const;
    process.env.AROVA_SRT_CLI = explicit;
    assert.equal((await provider.execute(AGENT, command)).output, "fixture");
    delete process.env.AROVA_SRT_CLI;
    assert.equal((await provider.execute(AGENT, command)).output, "fixture");
    unlinkSync(pinned);
    assert.equal((await provider.execute(AGENT, command)).output, "fixture");
    assert.deepEqual(resolved, [explicit, pinned, legacy]);
    unlinkSync(legacy);
    await assert.rejects(() => provider.execute(AGENT, command), /npm ci --prefix sandbox-host/i);
    assert.equal(resolved.length, 3, "missing opt-in runtime must refuse before runner invocation");
    assert.equal(providerFromEnv({}).name, "unconfigured");
  } finally {
    if (priorCli === undefined) delete process.env.AROVA_SRT_CLI;
    else process.env.AROVA_SRT_CLI = priorCli;
    process.chdir(priorCwd);
    rmSync(root, { recursive: true, force: true });
  }
});
