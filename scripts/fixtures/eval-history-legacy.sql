-- Disposable CI-only legacy fixture. The enclosing smoke script creates this empty database.
DO $$
BEGIN
  IF current_database() <> 'arova_eval_legacy_fixture' THEN
    RAISE EXCEPTION 'wrong database for legacy eval fixture';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'suite_runs'
      AND column_name IN ('expected_task_count','available_task_count','gate_threshold','gate_require_complete','gate_verdict')) THEN
    RAISE EXCEPTION 'expected the 0009 suite history schema';
  END IF;
END $$;

INSERT INTO public.workspaces(id,name,paused_at)
VALUES ('ea000000-0000-4000-8000-000000000001','Synthetic eval migration fixture',now());
INSERT INTO public.agents(id,workspace_id,name,role)
VALUES ('ea000000-0000-4000-8000-000000000002','ea000000-0000-4000-8000-000000000001','Synthetic agent','fixture');
INSERT INTO public.eval_tasks(id,workspace_id,agent_id,name,prompt,expected) VALUES
  ('ea000000-0000-4000-8000-000000000003','ea000000-0000-4000-8000-000000000001','ea000000-0000-4000-8000-000000000002','Fixture task 1','Fixture prompt','Fixture expected'),
  ('ea000000-0000-4000-8000-000000000004','ea000000-0000-4000-8000-000000000001','ea000000-0000-4000-8000-000000000002','Fixture task 2','Fixture prompt','Fixture expected'),
  ('ea000000-0000-4000-8000-000000000005','ea000000-0000-4000-8000-000000000001','ea000000-0000-4000-8000-000000000002','Fixture task 3','Fixture prompt','Fixture expected');
INSERT INTO public.eval_suites(id,workspace_id,agent_id,name,task_ids,call_ceiling)
VALUES ('ea000000-0000-4000-8000-000000000006','ea000000-0000-4000-8000-000000000001','ea000000-0000-4000-8000-000000000002','Fixture suite',
  '["ea000000-0000-4000-8000-000000000003","ea000000-0000-4000-8000-000000000004","ea000000-0000-4000-8000-000000000005"]'::jsonb,3);
INSERT INTO public.suite_runs(id,workspace_id,suite_id,status,passed,failed,skipped,errored,model_calls,"trigger")
VALUES ('ea000000-0000-4000-8000-000000000010','ea000000-0000-4000-8000-000000000001','ea000000-0000-4000-8000-000000000006','COMPLETE',1,1,1,0,2,'ci');
