# Agent HTTP acceptance matrix

`scripts/fixtures/agent-acceptance.mjs` runs Arova's built Next.js application and real
`/api/board` routes. It creates a synthetic HTTP model/MCP gateway **only on loopback** and uses a
new, empty PostgreSQL database. It does not call a live provider, run a host tool, add real users,
bill model credits, or deploy Arova.

The [disposable deployment smoke](../.github/workflows/deployment-smoke.yml) runs the matrix from
the built image against a separate empty database. It runs on relevant PRs and on every push to
`main`. Look for the named acceptance subtests and the synthetic agent HTTP PASS marker.

| Scenario | Assertion |
| --- | --- |
| Unary and SSE plain chat | One reply and one exact usage record; built-in and configured MCP tools remain off by default |
| MCP model-selected tools | Safe exact wire aliases, correlated SSE result, canonical tool ledger, malformed annotation and unadvertised calls refused |
| Person-triggered tools | Matching result, different response ID, application error, oversized body, and approval-required refusal |
| Tool-loop bounds | Seat ceiling and eight processed requests cap; no ninth execution, partial evidence and accurate usage |
| Interrupted synthesis | A later refusal retains earlier result provenance without replay or a fabricated usage charge |
| Approval | Streamed and unary model requests record one approval and one usage charge; rejection performs no effect |
| Consultation | Originating seat bound holds even when the consulted seat can do more; stored reply and delegation rows identify actual evidence |
| Brief/run | Success commits report and run evidence; missing terminal provider frame preserves partial and never reports completed |
| Stream interruption | Provider timeout and reader Stop preserve only received text, with one observed usage record and no replay |

## Run the same matrix locally

1. Build Arova in a dedicated checkout without `.env*` configuration files. The only database
   value needed at build time is a dummy URL, as used by the Dockerfile.
2. Start a **new disposable PostgreSQL 17 instance** on loopback, with the synthetic role,
   password and empty database below. Do not point this tool at any existing installation.
   The script refuses an existing schema and applies the numbered migrations itself.
3. Run from repository root with Node 22+ after `npm ci`:

```sh
DATABASE_URL=postgresql://build:build@127.0.0.1:1/build SCHEDULER_WORKER=off npm run build
AROVA_ACCEPTANCE_DATABASE_URL=postgresql://arova:arova_smoke_fixture@127.0.0.1:5432/arova_agent_acceptance \
  node --test scripts/fixtures/agent-acceptance.mjs
```

Use the actual port of **that disposable instance**. The matrix never resets a populated
database. Tear down its disposable instance after the run. The test application starts with a
minimal fixture-only environment and disables the clock. Model catalogue responses, completion
frames, MCP responses and browser-side Stop conditions are deterministic fixtures, not evidence
about a real vendor, identity provider, tenant configuration, or staging deployment.
