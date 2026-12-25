# Machine-readable eval gate evidence

Use the structured report for regression CI against an intended **test installation**:

```bash
npm run --silent evals -- --require-complete --json > eval-report.json
```

This is a real eval execution, not a configuration check: it uses the configured database and model, can spend model calls, and records suite-run history. For a read-only configuration inventory use `npm run doctor`. Optionally add `--suite "Suite name"` to select matching suites. Without `--json`, the gate retains its human-readable output.

The command writes exactly one versioned report on stdout in JSON mode. Invocation/configuration errors and unexpected execution failures produce fixed diagnostics on stderr; the JSON report remains parseable. `--help` explicitly prints help text instead. The shell's exit status is authoritative:

| Exit | Meaning |
|---|---|
| 0 | The selected gate policy did not fail. In default mode explicit skips or partial scored subsets can exit 0; check `allSuitesPassed` before claiming a full regression pass. |
| 1 | Gate failure, insufficient required coverage, or an interrupted execution. |
| 2 | Invalid arguments/threshold configuration or no suite matched the requested name. |

Example of a successful **synthetic** strict run:

```json
{
  "kind": "arova-eval-gate-report",
  "version": 1,
  "scope": "stored-eval-fragment-checks",
  "outcome": "completed",
  "policy": { "minimumPassRate": 0.9, "requireComplete": true },
  "selectedSuites": 1,
  "recordedSuites": 1,
  "allSuitesFullyScored": true,
  "allSuitesPassed": true,
  "summary": { "complete": 1, "partial": 0, "noEvidence": 0, "failed": 0 },
  "suites": [
    {
      "suiteId": "fixture-suite-id",
      "suiteName": "Fixture suite",
      "historyId": "fixture-history-id",
      "status": "COMPLETE",
      "expectedTasks": 2,
      "availableTasks": 2,
      "missingTasks": 0,
      "unstartedTasks": 0,
      "counts": { "passed": 2, "failed": 0, "skipped": 0, "errored": 0, "modelCalls": 2 },
      "evidence": "complete",
      "passRate": 1,
      "scored": 2,
      "thresholdMet": true,
      "failed": false,
      "verdict": "PASS",
      "skipReason": null,
      "startedAt": "2026-01-01T00:00:00.000Z",
      "finishedAt": "2026-01-01T00:00:01.000Z"
    }
  ],
  "exitCode": 0
}
```

- `outcome`: `completed`, `no-suites`, `unmatched-suite`, `invalid-options`, `invalid-configuration` or `runtime-error`. A completed execution can still fail the gate.
- `policy`: the exact gate threshold fraction and strict-mode flag, or null if configuration could not be established.
- `selectedSuites` is null if selection could not be completed. `recordedSuites` counts only suite histories acknowledged by the database. On interruption, some additional writes may have occurred: the report does not claim they were rolled back. For each eval attempt, the terminal run, verdict and audit event are committed together; if that transaction cannot be acknowledged, the CLI reports interruption rather than inventing a cancellation or a scored result. A run that was no longer running receives no new verdict.
- `allSuitesFullyScored` requires every selected suite to have complete scored coverage; it can be true when scores fail. `allSuitesPassed` additionally requires every verdict to be PASS. No suites or an interrupted run cannot satisfy either.
- `summary` counts coverage classes separately from failed gate policy. A suite can be complete and fail the gate. Per-suite `passRate` is a fraction over scored attempts only, or null without scored evidence. `counts.modelCalls` counts confirmed successful completion responses for the task attempts, not billable requests or network retries. A rejected or unconfirmed provider request does not invent a completed call; the suite stops when usage cannot be confirmed. `missingTasks` counts expected task references unavailable at run start; `unstartedTasks` counts available tasks not attempted.
- `status`: `COMPLETE`, `SKIPPED`, `STOPPED_AT_CEILING` (the configured call ceiling prevented starting the next task), or `STOPPED_EARLY` (an attempt explicitly halted further work, without claiming the ceiling was exhausted). Both stop statuses are incomplete coverage; scores, strict/default gate policy and exit behavior are unchanged. Older stored `STOPPED_AT_CEILING` rows could include other halts and keep their recorded value. Consumers should handle the additive status without interpreting it as success.
- `historyId` is the actual acknowledged suite-run history ID. Use `suiteId` to distinguish suites even if their names match. The report reflects the stored CI policy for these recorded rows, not today's settings. A skipped run may have a fixed `skipReason`; other non-scored outcomes are not guessed.

Treat the file as workspace data: it includes user-defined suite names and internal suite/history IDs. It contains no prompt/answer text, private provider configuration or credentials. The report measures only the configured expected-fragment tests, not broad model or application readiness.

Audit/full workspace JSON export does not include structured eval tasks, suites, results or suite-run history. The evidence report is a CI artifact, not a database backup or restore input. Preserve an operational database backup to retain historical evidence; see [workspace restore](WORKSPACE-RESTORE.md) and [suite history migration](EVAL-HISTORY-MIGRATION.md).

Version 1 also includes additive nullable `benchmarkCaseId` and `benchmarkContextId` fields. They identify recorded inputs, not a rate or a gate verdict. See [benchmark comparison and migration](EVAL-BENCHMARK.md).
