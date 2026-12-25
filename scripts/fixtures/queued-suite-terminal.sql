-- Only the disposable clone created by deployment-smoke.sh may execute this fixture.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'arova_eval_terminal_fixture'
    OR (SELECT count(*) FROM public.jobs) <> 0
    OR (SELECT count(*) FROM public.worker_heartbeats) <> 0
    OR (SELECT count(*) FROM public.workspaces WHERE paused_at IS NULL) <> 0 THEN
    RAISE EXCEPTION 'wrong database or active work for queued suite fixture';
  END IF;
END $$;
INSERT INTO public.workspaces(id, name, paused_at) VALUES
 ('ef000000-0000-4000-8000-000000000001','Synthetic queued suite fixture',NULL),
 ('ef000000-0000-4000-8000-000000000002','Synthetic foreign suite fixture',now());
INSERT INTO public.agents(id,workspace_id,name,role,provider) VALUES
 ('ef000000-0000-4000-8000-000000000003','ef000000-0000-4000-8000-000000000001','Fixture seat','fixture','local'),
 ('ef000000-0000-4000-8000-000000000004','ef000000-0000-4000-8000-000000000002','Fixture foreign seat','fixture','local');
INSERT INTO public.eval_tasks(id,workspace_id,agent_id,name,prompt,expected) VALUES
 ('ef000000-0000-4000-8000-000000000005','ef000000-0000-4000-8000-000000000001','ef000000-0000-4000-8000-000000000003','Synthetic task','Synthetic prompt','Synthetic expected'),
 ('ef000000-0000-4000-8000-000000000006','ef000000-0000-4000-8000-000000000002','ef000000-0000-4000-8000-000000000004','Synthetic foreign task','Synthetic prompt','Synthetic expected');
INSERT INTO public.eval_suites(id,workspace_id,agent_id,name,task_ids) VALUES
 ('ef000000-0000-4000-8000-000000000010','ef000000-0000-4000-8000-000000000001','ef000000-0000-4000-8000-000000000003','Completed fixture','["ef000000-0000-4000-8000-000000000005","ef000000-0000-4000-8000-000000000098"]'),
 ('ef000000-0000-4000-8000-000000000011','ef000000-0000-4000-8000-000000000001','ef000000-0000-4000-8000-000000000003','Audit refusal fixture','["ef000000-0000-4000-8000-000000000005"]'),
 ('ef000000-0000-4000-8000-000000000012','ef000000-0000-4000-8000-000000000001','ef000000-0000-4000-8000-000000000003','Completion refusal fixture','["ef000000-0000-4000-8000-000000000005"]'),
 ('ef000000-0000-4000-8000-000000000013','ef000000-0000-4000-8000-000000000002','ef000000-0000-4000-8000-000000000004','Foreign fixture','["ef000000-0000-4000-8000-000000000006"]');
-- Reject a late audit and, separately, the final job update after all aggregate records were written.
ALTER TABLE public.events ADD CONSTRAINT queued_suite_smoke_audit_refusal
 CHECK (type <> 'suite.scheduled_run' OR detail NOT LIKE 'Audit refusal fixture:%');
ALTER TABLE public.jobs ADD CONSTRAINT queued_suite_smoke_completion_refusal
 CHECK (id <> 'ef000000-0000-4000-8000-000000000022' OR status <> 'SUCCEEDED');
INSERT INTO public.jobs(id,workspace_id,kind,subject_id,payload,run_at)
SELECT id,'ef000000-0000-4000-8000-000000000001','eval_suite',subject_id,jsonb_build_object('suiteId',payload_id),now()-interval '1 minute'
FROM (VALUES
 ('ef000000-0000-4000-8000-000000000020'::uuid,'ef000000-0000-4000-8000-000000000010'::uuid,'ef000000-0000-4000-8000-000000000010'),
 ('ef000000-0000-4000-8000-000000000021','ef000000-0000-4000-8000-000000000011','ef000000-0000-4000-8000-000000000011'),
 ('ef000000-0000-4000-8000-000000000022','ef000000-0000-4000-8000-000000000012','ef000000-0000-4000-8000-000000000012'),
 ('ef000000-0000-4000-8000-000000000023','ef000000-0000-4000-8000-000000000099','ef000000-0000-4000-8000-000000000099'),
 ('ef000000-0000-4000-8000-000000000024','ef000000-0000-4000-8000-000000000013','ef000000-0000-4000-8000-000000000013'),
 ('ef000000-0000-4000-8000-000000000025','ef000000-0000-4000-8000-000000000010','ef000000-0000-4000-8000-000000000011')
) AS f(id,subject_id,payload_id);
COMMIT;
