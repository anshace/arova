-- Operational, nonportable state only. Historical RUNNING markers are not guessed.
CREATE UNIQUE INDEX routines_workspace_identity_unique ON routines(workspace_id,id);
CREATE UNIQUE INDEX runs_routine_identity_unique ON runs(workspace_id,routine_id,id);
CREATE TABLE routine_run_claims (
  routine_id uuid PRIMARY KEY, workspace_id uuid NOT NULL, run_id uuid UNIQUE NOT NULL,
  CONSTRAINT routine_run_claim_routine_scope FOREIGN KEY(workspace_id,routine_id)
    REFERENCES routines(workspace_id,id) ON DELETE CASCADE,
  CONSTRAINT routine_run_claim_run_scope FOREIGN KEY(workspace_id,routine_id,run_id)
    REFERENCES runs(workspace_id,routine_id,id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
