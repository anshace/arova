# Queue run ownership

Every new queued routine, manual Run now, triggered brief or evaluation task keeps its original job attempt. An attempt can own several runs. A duplicate brief keeps its first link. Inline and historical runs stay unlinked. Do not infer ownership from timestamps, request keys or the latest run on a job.

Before execution a short transaction locks the current running job in its workspace, checks its kind, worker, attempt and database-clock lease, and commits the new run and its link together. No external call runs inside it. A retained run protects its original link from direct deletion or updates. Its job cannot be deleted separately. The job FK is deferred until commit so deleting a complete workspace can cascade its own runs and links.

A matching recorded lease is not proof of progress. An expired or mismatched lease or a terminal job with a nonterminal run is uncertain. Observation never closes or replays a run. No raw worker ID or queue link is added to the board or portable workspace export.

## Controlled upgrade

1. Drain and stop every writer: web instances, scheduler, cron and queue workers. Never mix old age-based clocks with current writers.
2. Back up the target DB. Verify the archive checksum and restore it separately before migration.
3. Apply the numbered migrations in order, including `0012_run_queue_attempts.sql`. Do not run DDL at normal startup. The migration adds two unique indexes, one operational table, and immutable-link constraints. It changes no historical runs. Allow lock time for indexes on large tables.
4. Verify schema readiness before enabling writers. Rehearse on staging: disposable CI proves the fixture only, not production.
5. For a binary rollback, drain current writers and retain the additive schema. Use a verified version that never closes old runs based on age. Older writers create unlinked runs; the current reader displays that distinction. If data recovery is needed, restore a known backup separately, not by dropping provenance.

## Routine cancellation and release

Migration 0013 adds an operational routine-to-active-run claim. It does not rewrite earlier runs or guess which executor set a legacy RUNNING marker. Drain all writers during upgrade. A binary rollback is appropriate only after all current routine claims have drained; do not start old writers while an active current claim exists. Inspect ambiguous legacy outcomes manually rather than clearing or replaying them.

Inline and queued runs persist a new run and exact routine owner together. Every new provider request, including catalog lookups, is separately admitted against the same nonterminal run before sending. For a queued run, lock its original job first and check its exact worker, attempt, status and database-clock lease after obtaining the run lock. An expired or changed attempt cannot admit another transport or finalize its job as if it still owned it. An admitted request may complete after the stop; its observed usage stays, but the stopped result cannot publish a new answer. An ambiguous transport outcome is not automatically retried. Terminal outcome, matching routine claim release, visible reply and audit commit together. A late former owner cannot release a subsequent owner's claim.
