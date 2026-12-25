-- New queued runs retain exact attempt provenance. Never infer links for old runs.
CREATE UNIQUE INDEX runs_workspace_identity_unique ON runs(workspace_id,id);
CREATE UNIQUE INDEX jobs_workspace_identity_unique ON jobs(workspace_id,id);
CREATE TABLE run_queue_attempts (
  run_id uuid PRIMARY KEY, workspace_id uuid NOT NULL, job_id uuid NOT NULL,
  attempt integer NOT NULL CHECK (attempt > 0),
  worker_id text NOT NULL CHECK (length(worker_id) BETWEEN 1 AND 200),
  linked_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT run_queue_attempt_run_scope FOREIGN KEY (workspace_id,run_id)
    REFERENCES runs(workspace_id,id) ON DELETE CASCADE,
  CONSTRAINT run_queue_attempt_job_scope FOREIGN KEY (workspace_id,job_id)
    REFERENCES jobs(workspace_id,id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX run_queue_attempt_job_index ON run_queue_attempts(workspace_id,job_id,attempt);
CREATE FUNCTION protect_run_queue_attempt_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' OR EXISTS (
    SELECT 1 FROM runs WHERE workspace_id=OLD.workspace_id AND id=OLD.run_id
  ) THEN
    RAISE EXCEPTION 'A retained run queue attempt is immutable' USING ERRCODE='23514';
  END IF;
  RETURN OLD;
END
$$;
CREATE TRIGGER retain_run_queue_attempt BEFORE UPDATE OR DELETE ON run_queue_attempts
FOR EACH ROW EXECUTE FUNCTION protect_run_queue_attempt_identity();
