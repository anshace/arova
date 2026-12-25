-- Additive suite history evidence. Legacy rows and older writers leave all fields NULL.
-- Run this numbered migration only once, inside the deployment's reviewed transaction.
ALTER TABLE public.suite_runs
  ADD COLUMN expected_task_count integer,
  ADD COLUMN available_task_count integer,
  ADD COLUMN gate_threshold double precision,
  ADD COLUMN gate_require_complete boolean,
  ADD COLUMN gate_verdict text;

ALTER TABLE public.suite_runs
  ADD CONSTRAINT suite_runs_coverage_counts_check CHECK (
    (expected_task_count IS NULL AND available_task_count IS NULL)
    OR (
      expected_task_count IS NOT NULL AND available_task_count IS NOT NULL
      AND expected_task_count >= 0 AND available_task_count >= 0
      AND available_task_count <= expected_task_count
      AND passed >= 0 AND failed >= 0 AND skipped >= 0 AND errored >= 0 AND model_calls >= 0
      AND passed::bigint + failed + skipped + errored <= available_task_count
      AND model_calls <= available_task_count
    )
  ),
  ADD CONSTRAINT suite_runs_gate_evidence_check CHECK (
    (gate_threshold IS NULL AND gate_require_complete IS NULL AND gate_verdict IS NULL)
    OR (
      "trigger" = 'ci' AND expected_task_count IS NOT NULL
      AND gate_threshold IS NOT NULL AND gate_threshold >= 0 AND gate_threshold <= 1
      AND gate_require_complete IS NOT NULL AND gate_verdict IS NOT NULL
      AND gate_verdict IN ('PASS', 'PARTIAL', 'NO_EVIDENCE', 'FAIL')
    )
  );
