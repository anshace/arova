-- Optional immutable evidence captured by new writers; no default, no backfill.
ALTER TABLE public.suite_runs
  ADD COLUMN benchmark_case_id text,
  ADD COLUMN benchmark_context_id text,
  ADD CONSTRAINT suite_runs_benchmark_ids_check CHECK (
    (benchmark_case_id IS NULL OR benchmark_case_id ~ '^[0-9a-f]{64}$')
    AND (benchmark_context_id IS NULL OR (benchmark_case_id IS NOT NULL AND benchmark_context_id ~ '^[0-9a-f]{64}$'))
  );
