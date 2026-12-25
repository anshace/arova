# Upgrade suite history evidence (0010)

The eval dashboard and digests can now distinguish the intended task snapshot from the recorded scored subset. The database change is additive and nullable: `suite_runs` gains `expected_task_count`, `available_task_count`, `gate_threshold`, `gate_require_complete` and `gate_verdict`. No historical rows are backfilled from today's suite definitions or environment. Older runs and any run written by a rolled-back older app retain NULL evidence.

For new runs, manual, queued and CI writers record the original intended task count and the available task count at the start. Only CI records the actual threshold, strict/default policy and gate verdict. Missing tasks and tasks not started can then be distinguished from errors and skips. A complete scored run is not necessarily a passing run, and a manual/queued run has no stored CI verdict.

## Fresh installation

A genuinely empty Compose database volume applies the numbered `drizzle/*.sql` sequence, including [0010](../drizzle/0010_eval_run_evidence.sql), in order. Do not rerun baseline files on an initialized database.

## Existing installation

Follow the [always-on upgrade procedure](ALWAYS-ON.md), including a verified database archive and attachment backup/restore rehearsal. Keep schedulers, web application writes and queue workers stopped while applying the reviewed migration to the intended Arova-owned database.

1. Check ownership with `npm run db:check`. Confirm the database has all required baseline tables/columns through 0009; the ownership check is **not** a schema/version check. If the starting schema is unknown, stop and reconcile it before applying any SQL.
2. Check the catalog on an isolated restored clone using a trusted PostgreSQL client:

   ```sql
   SELECT column_name, data_type, is_nullable
   FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'suite_runs'
     AND column_name IN ('expected_task_count', 'available_task_count',
                         'gate_threshold', 'gate_require_complete', 'gate_verdict')
   ORDER BY column_name;
   ```

   From a verified 0009 schema this returns no rows. If all five target columns and the two validated constraints already exist, do not reapply the file. If only part is present, reconcile the schema before proceeding. Do not assume columns alone prove a compatible migration.

3. Run the one **unapplied** numbered migration on the restored clone first, then the intended deployment during its maintenance window only after verifying the clone. With a protected connection configuration, no shell tracing, and the exact intended database confirmed:

   ```bash
   psql "$DATABASE_URL" -X --set=ON_ERROR_STOP=1 --single-transaction \
     -f drizzle/0010_eval_run_evidence.sql
   ```

   The ALTER TABLE statements take a table lock. Do not use a destructive schema push or automatic backfill. A failed transaction must be investigated before retrying.

4. Verify that all five columns are nullable and both `suite_runs_coverage_counts_check` and `suite_runs_gate_evidence_check` exist and are validated:

   ```sql
   SELECT conname, convalidated
   FROM pg_constraint
   WHERE conrelid = 'public.suite_runs'::regclass
     AND conname IN ('suite_runs_coverage_counts_check', 'suite_runs_gate_evidence_check');
   ```

   Compare representative pre-existing history rows with the backup; counts must be unchanged and new evidence NULL. On a disposable test installation verify new manual, queued and CI history rows and inspect the coverage/recorded gate display. Do not use real provider calls solely to validate the migration.

5. Start the matching application version and verify `/api/ready` before resuming normal work and the queue worker. Current readiness depends on the new columns; an old schema is not ready for this release. Readiness checks catalog visibility, not full data or constraint integrity.

## Rollback

This additive change is designed to permit the previous application and worker to run against the upgraded schema, assuming that exact combination was verified on a clone. Roll back application and worker together. Older writers omit these fields and leave NULLs; the new reader treats those rows as unknown, never fabricating past gate evidence. Preserve the columns and data; do not drop or rewrite them to roll back the application.

If the previous release cannot run against the additive schema, restore the verified pre-upgrade archive to a separate volume/database and validate it before switching. Retain the upgraded database for recovery, and account for any work recorded after the backup. Never overwrite or delete an existing volume as a migration workaround. JSON workspace export is not a substitute for the operational database backup. Both audit and full JSON omit structured eval tasks, suites, results and suite-run evidence; a portable workspace restore does not recreate this history.

The disposable deployment smoke exercises the fresh schema, an independently restored 0009 fixture, the one-way migration, current readiness and old-writer compatibility without contacting providers or existing deployments.

Newer application versions also require [0011 benchmark identity](EVAL-BENCHMARK.md). Apply it after 0010 before expecting current readiness.
