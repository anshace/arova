# 54 — Continuous evals and the digest's drift section

**Status: SHIPPED 2026-11-23 (the reliability loop's stage 3: evals running continuously).**

**Problem.** Spec 45 shipped suites, a trend and a CI gate — but the industry's stage 3 is evals
**running continuously**, and the digest said nothing about quality drift.

**Scope shipped.**
- **Suite cadences**: a suite may carry a cadence; the tick claims it by predicate and enqueues a
  durable `eval_suite` job (occurrence-keyed, queue-only). The worker runs it through the same
  runner the board and the CI gate use, records a `suite_runs` row with `trigger: "queue"`, and
  writes a `suite.scheduled_run` event. Without a model key the run **SKIPS honestly into the
  history**, so the trend shows the gap instead of hiding it.
- **Eval drift in the digest**: the worker compares the latest scored run per suite with the one
  before it and passes drifted suites (below `EVAL_GATE_MIN_PASS` or below their own previous
  rate) to the digest's pure builder — the digest section names the suite, the rate and what it
  was. The gate stays the operator's env; the pure section is pre-filtered facts by contract.
- `createSuite` accepts a cadence; the suite form and rows show it ("on demand" when absent).
- `src/lib/eval-gate-config.ts` — the shared gate default, imported by the CI script and the
  worker-side threshold.

**Acceptance met.** 366/366 tests (the drift section tested pure: a drop names both rates; a suite
at its gate earns no line — filtered by the worker's env gate before the pure half), tsc clean,
migration applied.

**Honest boundary.** A scheduled suite without a key records SKIPPED runs on its cadence — visible
in the trend, never silent; the digest's drift judgment is substring-gate arithmetic, not a judge.
