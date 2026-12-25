# Feature 19 — Local OS sandbox (execution tier)

## The problem

Arova can run a command only in its own Node process (the four local tools and `web_fetch`).
There is no shell, no workspace and no way to run an agent's actual tool work. The obvious
answer — E2B or a Docker supervisor — needs a key, a daemon or a cloud account. Claude Code's
approach uses the host OS instead: Seatbelt on macOS, `bubblewrap` on Linux/WSL2, or a dedicated
Windows user + WFP filters, with a host-side proxy for network policy. Anthropic open-sourced it
as `@anthropic-ai/sandbox-runtime` (Apache-2.0, v0.0.81).

This feature uses it as a **peer provider behind Arova's existing `SandboxProvider` contract**.
It is an execution tier: shell commands and a persistent workspace. It is not a desktop.

**Current packaging:** the opt-in native host runtime is installed separately from the app with `npm ci --prefix sandbox-host` (or its frozen Bun lock). The default root and Docker installation omit it; a valid `AROVA_SRT_CLI` or the legacy root CLI is still supported. Follow the current README for migration/provisioning; the historical verification notes below predate this packaging change. Separation does not remediate the host package's upstream dependency advisory.

## Provider contract

`src/lib/sandbox.ts` now has two implementations:

- `UnconfiguredSandboxProvider` — refuses everything (the default).
- `LocalOsSandboxProvider` — `name: "local-os"`, capabilities:
  `{graphical:false, pty:true, snapshots:false, takeover:false, persistentHome:true, multiScreen:false}`.

`create` makes a per-agent workspace under `AROVA_SANDBOX_ROOT` (default `.arova/sandboxes/<agentId>`)
and writes `srt-settings.json`. `execute` accepts only `{type:"computer", action:"exec",
input:{command}}`, runs the packaged CLI via `process.execPath` (not a `.cmd` shim or a host shell),
and returns stdout/stderr. `browser`/`stream` refuse with "no GUI stream". `destroy` removes the
workspace. There is no memory snapshot; `pause`/`stop` are no-ops because no process persists
between commands.

## Settings (server-side, never model- or browser-controlled)

- `network.allowedDomains`: from `AROVA_SANDBOX_ALLOWED_DOMAINS`, empty by default. srt's proxy
  denies loopback, cloud metadata and host interface addresses; the empty allowlist is the
  CVE-2025-66479 regression case and must deny everything.
- `filesystem.allowWrite`: the agent workspace only.
- `filesystem.denyRead`: `~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.azure`, `.env`, `.env.local`,
  and the project-root `.env`/`.env.local` by absolute path.
- `denyWrite`: `.env`, `.env.local`.

## Server behaviour

`runSandboxCommand` (a manual, human-triggered action) creates a real `runs` row and step, upserts a
`sandboxes` row (`provider:"local-os"`, `READY`/`ERROR`), calls the provider, records the output,
audits `sandbox.ran` or `sandbox.refused`, and returns `{sandbox:{ok, output|error, runId, provider}}`.
A provider failure is a `FAILED` run, not an HTTP error, so the console can show the exact sentence.
The old `sandboxAction` now points to this action and says the local provider has no desktop.

## UI

Integrations → Sandbox: provider and capability chips, the opt-in status, a seat selector, a command
box, Run and Check. The output/refusal is rendered in the existing code block; the run appears in
Runs and the activity board. Settings → Deployment limits names the provider and says "shell only,
no GUI".

## Security and honest limits

- The sandbox shares the host kernel. It is a process boundary, not a VM; not a multi-tenant
  isolation boundary.
- The model cannot edit the settings or toggle the sandbox. The command is typed by a human in the
  console; the model does not call it.
- A shell is high risk. Credentials are denied by path, network is default-deny, and every command
  is audited. Do not run this as a public multi-tenant service without a stronger provider.
- Windows requires one-time provisioning if not already installed: `node sandbox-host/node_modules/@anthropic-ai/sandbox-runtime/dist/cli.js windows-install`
  from an elevated native console (or use the configured vendor JS entry; UAC + a local
  `srt-sandbox` user and WFP filters). On a shared machine use `--skip-profile-grant`.
- The package is pre-1.0 and adds a high `zod` advisory. Pin it; keep the capability opt-in.

## Out of scope

GUI/desktop, VNC/stream, takeover, snapshots/resume, multi-screen, headless browser guarantees
(Chromium under srt needs its own spike; macOS is known broken), automatic model tool calls, and a
hosted multi-tenant policy.

## Verification

- `src/lib/sandbox.test.ts` **9/9**: settings allow/deny and empty network, allowlist parsing,
  capabilities, create + execute via an injected runner (no host shell), output cap, non-zero refusal,
  browser/stream refusal, path traversal rejection, unconfigured refusal.
- `npm test` **219/219**.
- Output is capped at 20,000 characters with an explicit truncation line; `resetSandbox` deletes the
  per-agent workspace and the `sandboxes` row while keeping the runs/audit; the Sandbox tab shows the
  selected seat's workspace state and recent sandbox runs.
- The proposed config passes `SandboxRuntimeConfigSchema`; the CLI and library fail closed on this
  Windows host with the exact "Sandbox user is not provisioned" message until the UAC install.
- Live: with `AROVA_SANDBOX_PROVIDER=local-os`, Integrations → Sandbox showed the provider and
  capability chips; Check ran, created a `Sandbox · Scout` FAILED run, an ERROR `sandboxes` row, and
  rendered the refusal. A successful command is **not** verified on this host until the owner runs
  `npx srt windows-install`.

## Windows provisioning, measured (2026-10-28, late)
The owner ran `npx srt windows-install`. What that leaves behind, and what the app must do about it:

- **The profile read grant is a separate, opt-in step that can be the whole outage.** The install
  records it; if it is `incomplete` (an interrupted run), every `initialize()` refuses — not just the
  profile-dependent part. `profile grant` and `profile forget` both rewrite ~900 recorded ACLs;
  `forget` took over an hour here (it removes the inherited ACE from `C:\Users\Ansh\Documents` last).
  This app does not need the profile read, so the right install is
  `npx srt windows-install --skip-profile-grant`; `profile forget` is the way back from a bad grant.
- **`denyRead` entries under `~` were the slow path.** Denying `~/.ssh` etc. makes the runtime rewrite
  the profile root's DACL and walk the tree; with those entries removed the persistent ACL grant
  finished in under a second. On Windows the credential stores are already protected — the profile
  grant's own exclusions cover them, and without a grant the profile is unreadable — so
  `buildSrtSettings` now emits home denies only on non-Windows platforms. Project `.env` denies stay
  on every platform.
- **`seclogon` must be running.** The first `exec` after provisioning spawns the runner with
  `CreateProcessWithLogonW`; without the Secondary Logon service it fails with a typed error. Here it
  is running (`user.seclogon: ok`).
- **Still refusing on this host:** even with `seclogon` running and the grant `none`, `srt-win exec`
  and the WFP probe fail with `CreateProcessWithLogonW(srt-sandbox): Access is denied (0x80070005)`.
  The account is enabled, the credential is present, the profile directory exists, and no sandbox-user
  process is left over. A clean reinstall (`uninstall` + `install --skip-profile-grant`, UAC) is the
  next step; if it still refuses, this host cannot start the sandbox account and the provider stays
  fail-closed. **A successful sandbox command is still unverified here.**
- The Sandbox tab now states the Windows prerequisite and why the profile grant is skipped.

### After the reinstall: the remaining refusal is a Windows logon right (2026-10-28)
- **Workspace moved outside the profile.** With `--skip-profile-grant`, the sandbox account cannot
  traverse `C:\Users\<name>`, so a workspace inside the project was reported as `mapped_drive_cwd`
  ("C:\ is DRIVE_REMOTE"). The default Windows root is now `%PUBLIC%\arova\sandboxes`; the same
  command then reached the logon step instead. `AROVA_SANDBOX_ROOT` still overrides.
- **The command budget must cover `initialize()`.** The runtime's own WFP probe has a 30 s budget and
  can retry; our 30 s cap killed setup mid-probe and surfaced only "timed out". The default is now
  120 s (still `AROVA_SANDBOX_TIMEOUT_MS`), so the runtime's typed refusal reaches the UI. Measured
  refusal now reads: `WFP egress fence could not be verified — … CreateProcessWithLogonW(srt-sandbox):
  Access is denied (0x80070005) …`.
- **Why it refuses here, evidenced:** the installer adds `SeDenyNetworkLogonRight`,
  `SeDenyBatchLogonRight`, `SeDenyServiceLogonRight` and `SeDenyRemoteInteractiveLogonRight` for
  `srt-sandbox` (strings in the vendored `srt-win.exe`). This session is a Remote Desktop logon
  (`REMOTE INTERACTIVE LOGON`), and `CreateProcessWithLogonW` creates the process in the caller's
  session — so the deny right refuses it. Consistent with every symptom; not yet proven by a console-
  session run. A console session should work without any policy change; removing that right (secpol,
  elevated) would allow it in RDP at the cost of the installer's hardening.
- **A successful sandbox command is still unverified on this host.** The provider stays fail-closed
  and says exactly why.

## The WSL provider (interim, built 2026-10-28)
**Why:** on this host the host-native runtime cannot start in a Remote Desktop session (its sandbox
account carries `SeDenyRemoteInteractiveLogonRight`, so `CreateProcessWithLogonW` is refused). The
machine already has WSL2 (Ubuntu, `bwrap`) and no container or VM is added: a second provider runs
commands in bubblewrap inside that distro.

**What it guarantees:** `--unshare-all` (user, pid, network, ipc, uts, cgroup), a read-only `/`,
only the workspace writable (`/var/tmp/arova-sandboxes/<agent>`), a private `/tmp`, a **cleared
environment**, and `--tmpfs` over both the Linux home and the Windows profile (`/mnt/c/Users/<name>`),
so neither is readable. The command is written to a script file inside the workspace and executed —
no shell quoting layer sees user text.

**What it does not:** network is *absent*, not allow-listed — there is no proxy and no per-domain
policy; there is no seccomp violation monitor and no snapshot/GUI. The process runs as the WSL user
inside namespaces, not as a separate account.

**How it is chosen:** `AROVA_SANDBOX_PROVIDER=wsl` (or `wsl-bwrap`); `AROVA_SANDBOX_ROOT` overrides
the Linux workspace root; the command budget is 120 s. The Sandbox panel states all of this.

**Verified (2026-10-28, live through the app's API):** `echo arova-wsl-ok` → the real output;
`test -e /mnt/c/Users/Ansh/…/memory.md` → `hidden` while the same file is visible on the host;
`/dev/tcp/1.1.1.1/443` → `Network is unreachable`; writing `/etc/arova-sandbox-escape` →
`Read-only file system`; `ls /home/ansh | wc -l` → `0`; five commands stored as five runs (3
COMPLETED, 2 FAILED) with five audits. Script: `.impeccable/sandbox-wsl-proof.mjs`. Real Chrome:
Integrations → Sandbox → Check prints `arova-sandbox-ok`, `CONSOLE: []`, no overflow
(`.impeccable/cdp-sandbox-check.mjs`). Unit: `src/lib/sandbox-wsl.test.ts` 5/5 (argv layout, script
staging, refusal, capabilities, no GUI).
