-- Bounded to the existing isolated archive-upgrade rehearsal; no historical backfill.
DO $$
BEGIN
  IF current_database() <> 'arova_eval_upgrade_fixture' OR
    NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.suite_runs'::regclass
      AND conname='suite_runs_benchmark_ids_check' AND convalidated)
    OR (SELECT count(*) FROM suite_runs) <> 8
    OR EXISTS(SELECT 1 FROM suite_runs WHERE benchmark_case_id IS NOT NULL OR benchmark_context_id IS NOT NULL)
  THEN RAISE EXCEPTION 'unexpected benchmark migration fixture'; END IF;
  BEGIN
    UPDATE suite_runs SET benchmark_context_id=repeat('a',64) WHERE id='ea000000-0000-4000-8000-000000000010';
    RAISE EXCEPTION 'orphan context accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE suite_runs SET benchmark_case_id='invalid' WHERE id='ea000000-0000-4000-8000-000000000010';
    RAISE EXCEPTION 'malformed case identity accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
