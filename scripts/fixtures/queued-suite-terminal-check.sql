-- Check aggregate records, exact job state, expired ambiguous leases and zero provider usage.
SELECT current_database() = 'arova_eval_terminal_fixture'
  AND (SELECT count(*) FROM public.jobs)=6
  AND EXISTS (SELECT 1 FROM public.jobs
    WHERE id='ef000000-0000-4000-8000-000000000020' AND status='SUCCEEDED'
      AND attempts=1 AND lease_until IS NULL AND last_error IS NULL)
  AND (SELECT count(*) FROM public.jobs
    WHERE id IN ('ef000000-0000-4000-8000-000000000021','ef000000-0000-4000-8000-000000000022')
      AND status='RUNNING' AND attempts=1 AND worker_id IS NOT NULL AND lease_until < now())=2
  AND (SELECT count(*) FROM public.jobs
    WHERE id IN ('ef000000-0000-4000-8000-000000000023','ef000000-0000-4000-8000-000000000024','ef000000-0000-4000-8000-000000000025')
      AND status='FAILED' AND attempts=1 AND lease_until IS NULL AND last_error='The scheduled suite or seat is unavailable.')=3
  AND (SELECT count(*) FROM public.suite_runs)=1
  AND EXISTS (SELECT 1 FROM public.suite_runs h JOIN public.eval_suites s ON s.id=h.suite_id AND s.workspace_id=h.workspace_id
    WHERE h.suite_id='ef000000-0000-4000-8000-000000000010' AND h."trigger"='queue'
      AND h.status='SKIPPED' AND s.status=h.status AND h.expected_task_count=2 AND h.available_task_count=1
      AND h.skipped=1 AND s.skipped=h.skipped AND h.model_calls=0 AND s.model_calls=0
      AND h.gate_threshold IS NULL AND h.gate_require_complete IS NULL AND h.gate_verdict IS NULL
      AND s.started_at=h.started_at AND s.finished_at=h.finished_at)
  AND (SELECT count(*) FROM public.eval_suites WHERE status='READY' AND started_at IS NULL AND finished_at IS NULL
    AND passed=0 AND failed=0 AND skipped=0 AND errored=0 AND model_calls=0
    AND id IN ('ef000000-0000-4000-8000-000000000011','ef000000-0000-4000-8000-000000000012','ef000000-0000-4000-8000-000000000013'))=3
  AND (SELECT count(*) FROM public.events WHERE type='suite.scheduled_run')=1
  AND EXISTS (SELECT 1 FROM public.events WHERE type='suite.scheduled_run'
    AND workspace_id='ef000000-0000-4000-8000-000000000001' AND agent_id='ef000000-0000-4000-8000-000000000003'
    AND detail LIKE 'Completed fixture: SKIPPED%')
  AND (SELECT count(*) FROM public.eval_results)=0 AND (SELECT count(*) FROM public.runs)=0
  AND (SELECT count(*) FROM public.model_usage)=0;
