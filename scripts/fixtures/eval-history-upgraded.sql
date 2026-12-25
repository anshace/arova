-- Disposable CI-only upgraded clone fixture. Do not run against any deployment database.
DO $$
BEGIN
  IF current_database() <> 'arova_eval_upgrade_fixture' THEN
    RAISE EXCEPTION 'wrong database for upgraded eval fixture';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.suite_runs'::regclass AND convalidated
    AND conname IN ('suite_runs_coverage_counts_check','suite_runs_gate_evidence_check')) <> 2 THEN
    RAISE EXCEPTION 'eval evidence constraints not validated';
  END IF;
  IF (SELECT count(*) FROM public.suite_runs) <> 1 OR NOT EXISTS (
    SELECT 1 FROM public.suite_runs WHERE id = 'ea000000-0000-4000-8000-000000000010'
      AND passed = 1 AND failed = 1 AND skipped = 1 AND errored = 0 AND model_calls = 2 AND "trigger" = 'ci'
      AND expected_task_count IS NULL AND available_task_count IS NULL AND gate_threshold IS NULL
      AND gate_require_complete IS NULL AND gate_verdict IS NULL
  ) THEN RAISE EXCEPTION 'restored legacy history changed'; END IF;
END $$;

-- Old application insert explicitly names only the old columns. The additive schema must allow it.
INSERT INTO public.suite_runs(id,workspace_id,suite_id,status,passed,failed,skipped,errored,model_calls,"trigger")
VALUES ('ea000000-0000-4000-8000-000000000011','ea000000-0000-4000-8000-000000000001','ea000000-0000-4000-8000-000000000006','SKIPPED',0,0,2,0,0,'queue');

-- Representative new person, queue and CI writer shapes (no task execution or providers).
INSERT INTO public.suite_runs(id,workspace_id,suite_id,status,passed,failed,skipped,errored,model_calls,"trigger",
  expected_task_count,available_task_count,gate_threshold,gate_require_complete,gate_verdict) VALUES
  ('ea000000-0000-4000-8000-000000000012','ea000000-0000-4000-8000-000000000001','ea000000-0000-4000-8000-000000000006','COMPLETE',2,1,0,0,3,'person',3,3,NULL,NULL,NULL),
  ('ea000000-0000-4000-8000-000000000013','ea000000-0000-4000-8000-000000000001','ea000000-0000-4000-8000-000000000006','COMPLETE',1,0,0,1,2,'queue',3,2,NULL,NULL,NULL),
  ('ea000000-0000-4000-8000-000000000014','ea000000-0000-4000-8000-000000000001','ea000000-0000-4000-8000-000000000006','COMPLETE',2,0,0,0,2,'ci',3,2,.9,false,'PARTIAL'),
  ('ea000000-0000-4000-8000-000000000015','ea000000-0000-4000-8000-000000000001','ea000000-0000-4000-8000-000000000006','COMPLETE',2,0,0,0,2,'ci',3,2,.9,true,'FAIL'),
  ('ea000000-0000-4000-8000-000000000016','ea000000-0000-4000-8000-000000000001','ea000000-0000-4000-8000-000000000006','SKIPPED',0,0,2,0,0,'ci',3,2,.9,false,'NO_EVIDENCE'),
  ('ea000000-0000-4000-8000-000000000017','ea000000-0000-4000-8000-000000000001','ea000000-0000-4000-8000-000000000006','COMPLETE',3,0,0,0,3,'ci',3,3,0,true,'PASS');

DO $$
DECLARE
  bad record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.suite_runs WHERE id = 'ea000000-0000-4000-8000-000000000011'
      AND skipped = 2 AND model_calls = 0 AND "trigger" = 'queue'
      AND expected_task_count IS NULL AND available_task_count IS NULL AND gate_threshold IS NULL
      AND gate_require_complete IS NULL AND gate_verdict IS NULL
  ) THEN RAISE EXCEPTION 'rollback writer did not preserve unknown evidence'; END IF;
  IF (SELECT count(*) FROM public.suite_runs) <> 8
      OR (SELECT count(*) FROM public.suite_runs WHERE expected_task_count IS NOT NULL) <> 6
      OR (SELECT count(*) FROM public.suite_runs WHERE gate_verdict IS NOT NULL) <> 4
      OR NOT EXISTS (SELECT 1 FROM public.suite_runs WHERE gate_threshold = 0 AND gate_require_complete AND gate_verdict = 'PASS') THEN
    RAISE EXCEPTION 'valid new evidence rows not preserved';
  END IF;

  FOR bad IN SELECT * FROM (VALUES
    ('missing expected',NULL::integer,1,1,0,0,0,1,'person',NULL::double precision,NULL::boolean,NULL::text),
    ('missing available',1,NULL,1,0,0,0,1,'person',NULL,NULL,NULL),
    ('negative expected',-1,0,0,0,0,0,0,'person',NULL,NULL,NULL),
    ('available exceeds expected',1,2,1,0,0,0,1,'person',NULL,NULL,NULL),
    ('attempts exceed available',2,1,2,0,0,0,1,'person',NULL,NULL,NULL),
    ('count sum overflow',2147483647,2147483647,2147483647,2147483647,0,0,0,'person',NULL,NULL,NULL),
    ('negative count',1,1,-1,0,0,0,0,'person',NULL,NULL,NULL),
    ('model calls exceed available',1,1,1,0,0,0,2,'queue',NULL,NULL,NULL),
    ('negative model calls',1,1,1,0,0,0,-1,'queue',NULL,NULL,NULL),
    ('partial gate fields',1,1,1,0,0,0,1,'ci',.9,NULL,'PASS'),
    ('non-CI gate',1,1,1,0,0,0,1,'person',.9,true,'PASS'),
    ('gate without coverage',NULL,NULL,1,0,0,0,1,'ci',.9,true,'PASS'),
    ('bad verdict',1,1,1,0,0,0,1,'ci',.9,true,'UNKNOWN'),
    ('negative threshold',1,1,1,0,0,0,1,'ci',-.1,true,'PASS'),
    ('threshold above one',1,1,1,0,0,0,1,'ci',1.1,true,'PASS'),
    ('threshold NaN',1,1,1,0,0,0,1,'ci','NaN'::double precision,true,'PASS'),
    ('threshold infinity',1,1,1,0,0,0,1,'ci','Infinity'::double precision,true,'PASS')
  ) AS cases(label,expected,available,passed,failed,skipped,errored,calls,run_trigger,threshold,require_complete,verdict)
  LOOP
    BEGIN
      INSERT INTO public.suite_runs(workspace_id,suite_id,status,passed,failed,skipped,errored,model_calls,"trigger",
        expected_task_count,available_task_count,gate_threshold,gate_require_complete,gate_verdict)
      VALUES ('ea000000-0000-4000-8000-000000000001','ea000000-0000-4000-8000-000000000006','COMPLETE',
        bad.passed,bad.failed,bad.skipped,bad.errored,bad.calls,bad.run_trigger,bad.expected,bad.available,bad.threshold,bad.require_complete,bad.verdict);
      RAISE EXCEPTION 'accepted invalid eval history evidence: %', bad.label;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  IF (SELECT count(*) FROM public.suite_runs) <> 8 THEN RAISE EXCEPTION 'invalid evidence survived'; END IF;
END $$;
