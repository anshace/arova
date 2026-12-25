# Synthetic Workbench browser smoke

The [Synthetic Workbench browser smoke](../.github/workflows/browser-smoke.yml) uses the real
production Next.js page and CSS in headless Chromium. An isolated loopback proxy serves
synthetic same-origin API responses and blocks external requests. The suite never signs up a
real account, queries an application database, runs a model, or uploads a real document.
The browser dependency has its own lockfile and is excluded from the build image.

## Run the suite

Use a disposable checkout without live `.env` configuration files. Run from the project root
with Node 22+:

```sh
npm ci --no-audit --no-fund
npm --prefix scripts/browser-smoke ci --ignore-scripts --no-audit --no-fund
npm --prefix scripts/browser-smoke run install-chromium
DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:1/browser_fixture_never_connected \
  SCHEDULER_WORKER=off NEXT_TELEMETRY_DISABLED=1 npm run build
npm --prefix scripts/browser-smoke test
```

The Playwright command installs the Chromium revision pinned by the test lock; add `-- --with-deps`
on a disposable Linux runner that is missing Chromium system libraries. An existing trusted
Chromium executable can be selected with `AROVA_BROWSER_EXECUTABLE` for a local diagnostic.
Use the pinned CI browser for release evidence. Optional Actions runs can be started on demand;
fixture or Workbench-source PRs run them automatically without changing the required Verify or deployment-smoke checks.

## What it covers

- Required sign-in, first-agent onboarding dialog keyboard focus, successful conversation focus,
  and page overflow at 320, 390 and 1280 px.
- Direct Send/Stop and retained partial text, draft isolation between seats and file-chip removal.
- Team brief Stop and retained channel evidence.
- Routine form failure keeps inputs, retry preserves the schedule, and a late result cannot dismiss another draft.
- Explicit zero versus blank retention settings.
- Agent settings, nested destructive confirmation, run details, and team form focus at 390 and 1280 px.
- Approval, rejection, automatic expiry, off-window records and unrelated keyboard focus.
- Viewer, operator, legacy member, owner and cookie-demo controls; no viewer mutation request.

This is browser UX evidence against synthetic responses, not proof of tenant authorization,
backup/restore, identity-provider, provider connectivity, or a deployed installation.
