import { test } from "node:test";
import assert from "node:assert/strict";
import { WslSandboxProvider, wslBwrapArgs, type WslRunner } from "./sandbox-wsl.ts";

const AGENT = "11111111-1111-4111-8111-111111111111";

test("the bwrap argv hides both homes, binds only the workspace and unshares everything", () => {
  const args = wslBwrapArgs({ workspace: "/var/tmp/arova/agent", home: "/home/tester", windowsHome: "/mnt/c/Users/tester", script: "/var/tmp/arova/agent/run.sh" });
  assert.ok(args.includes("--unshare-all"), "network, pid and user namespaces are all unshared");
  assert.deepEqual(args.slice(args.indexOf("--bind"), args.indexOf("--bind") + 3), ["--bind", "/var/tmp/arova/agent", "/var/tmp/arova/agent"]);
  assert.deepEqual(args.slice(args.indexOf("--tmpfs", args.indexOf("--bind") + 3), args.indexOf("--tmpfs", args.indexOf("--bind") + 3) + 2), ["--tmpfs", "/home/tester"]);
  assert.ok(args.includes("/mnt/c/Users/tester"), "the Windows profile is hidden too");
  assert.deepEqual(args.slice(-2), ["bash", "/var/tmp/arova/agent/run.sh"]);
  assert.ok(args.includes("--clearenv"), "the host environment does not leak into the command");
});

test("execute writes the command as a script (no shell quoting) and runs bwrap", async () => {
  const calls: { args: string[]; stdin?: string }[] = [];
  const runner: WslRunner = async (args, opts) => { calls.push({ args, stdin: opts.stdin }); return { code: 0, stdout: "hello", stderr: "" }; };
  const p = new WslSandboxProvider({ root: "/var/tmp/arova", home: "/home/tester", windowsHome: "/mnt/c/Users/tester", runner });
  const out = await p.execute(AGENT, { type: "computer", action: "exec", input: { command: "echo hi && echo 'quoted'" } });
  assert.equal(out.output, "hello");
  assert.deepEqual(calls[0].args.slice(0, 2), ["mkdir", "-p"]);
  assert.deepEqual(calls[1].args.slice(0, 2), ["tee", `/var/tmp/arova/${AGENT}/.arova-run.sh`]);
  assert.match(String(calls[1].stdin), /echo hi && echo 'quoted'/, "the command is passed verbatim");
  assert.equal(calls[2].args[0], "bwrap");
  assert.deepEqual(calls[3].args.slice(0, 2), ["rm", "-f"]);
});

test("a non-zero sandbox exit is a refusal with its output, not a success", async () => {
  const runner: WslRunner = async args => args[0] === "bwrap"
    ? { code: 2, stdout: "", stderr: "bash: no such file" }
    : { code: 0, stdout: "", stderr: "" };
  const p = new WslSandboxProvider({ root: "/var/tmp/arova", home: "/home/tester", runner });
  await assert.rejects(p.execute(AGENT, { type: "computer", action: "exec", input: { command: "nope" } }), /no such file/);
});

test("the provider advertises a shell but no GUI, snapshot or takeover", () => {
  const p = new WslSandboxProvider({ runner: async () => ({ code: 0, stdout: "", stderr: "" }) });
  assert.deepEqual(p.capabilities, { graphical: false, pty: true, snapshots: false, takeover: false, persistentHome: true, multiScreen: false });
});

test("a browser or stream request is refused rather than faked", async () => {
  const p = new WslSandboxProvider({ runner: async () => ({ code: 0, stdout: "", stderr: "" }) });
  await assert.rejects(p.browser(), /no GUI/);
  await assert.rejects(p.stream(), /no GUI/);
});

test("a clipped home lookup is refused before workspace creation", async () => {
  const calls: string[] = [];
  const runner: WslRunner = async args => {
    calls.push(args[0]);
    return { code: 0, stdout: "/" + "x".repeat(19_999), stderr: "", stdoutUnits: 20_001, stderrUnits: 0 };
  };
  const p = new WslSandboxProvider({ runner });
  await assert.rejects(p.create({ workspaceId: "w", agentId: AGENT }), /could not resolve its home directory/i);
  assert.deepEqual(calls, ["sh"]);
});

test("bounded WSL output preserves the timeout refusal and still cleans up", async () => {
  const calls: string[] = [];
  const runner: WslRunner = async args => {
    calls.push(args[0]);
    return args[0] === "bwrap"
      ? { code: null, stdout: "x".repeat(20_000), stderr: "e".repeat(20_000),
          stdoutUnits: 81_000, stderrUnits: 50_000, diagnostic: "(timed out after 120000ms)" }
      : { code: 0, stdout: "", stderr: "" };
  };
  const p = new WslSandboxProvider({ home: "/home/tester", runner });
  await assert.rejects(p.execute(AGENT, { type: "computer", action: "exec", input: { command: "mock command" } }),
    (error: unknown) => error instanceof Error &&
      /output capture truncated/i.test(error.message) &&
      /stdout 81,000 and stderr 50,000 decoded UTF-16 units/i.test(error.message) &&
      /timed out after 120000ms/.test(error.message) && error.message.length < 21_000);
  assert.deepEqual(calls, ["mkdir", "tee", "bwrap", "rm"]);
});

test("WSL setup errors retain bounded stderr and timeout diagnostics", async () => {
  for (const failing of ["mkdir", "tee"]) {
    const runner: WslRunner = async args => args[0] === failing
      ? { code: null, stdout: "not error output", stderr: "e".repeat(20_000),
          stdoutUnits: 16, stderrUnits: 20_001, diagnostic: "(timed out after 120000ms)" }
      : { code: 0, stdout: "", stderr: "" };
    const p = new WslSandboxProvider({ home: "/home/tester", runner });
    await assert.rejects(p.execute(AGENT, { type: "computer", action: "exec", input: { command: "mock command" } }),
      (error: unknown) => error instanceof Error && !error.message.includes("not error output") &&
        /output capture truncated/i.test(error.message) && /timed out after 120000ms/.test(error.message) &&
        error.message.length < 21_000);
  }
});
