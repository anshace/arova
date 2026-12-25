# Persistent attachment storage

Arova stores uploaded bytes under `/app/.data/attachments/<workspace-id>/<file-id>` in the container.
PostgreSQL stores message references and their expected sizes, **not the bytes**. A plain Compose
stack has no attachment volume; a container recreation can remove its writable layer. An ordinary
`docker compose up --build` is therefore not a safe upgrade for an old installation with files.
Adding a mount without first recovering that layer is unsafe too: a mount hides what is underneath.

The optional `deploy/docker-compose.attachments.yml` overlay mounts an existing host directory in
the web and queue-worker containers. It never automatically creates the host path or migrates data.
It runs a read-only integrity check before either service starts and refuses startup if referenced
files are missing, malformed, not regular files, unreadable, or have unexpected sizes. Checks are
bounded and log counts rather than file names, IDs, or content. This is a path/size check, not a
content checksum or backup. The regular Compose stack without the overlay remains unchanged; do
not switch back to it after migration.

## New installation

On the Linux Docker host, create a private storage directory outside the checkout:

```bash
export AROVA_ATTACHMENTS_DIR="$HOME/arova-attachments"
install -d -m 700 "$AROVA_ATTACHMENTS_DIR"

# From the root of the checkout after configuring .env:
docker compose --env-file .env -f deploy/docker-compose.yml \
  -f deploy/docker-compose.attachments.yml --profile worker up -d --build
```

Keep the same absolute directory (export it again or set it in your local .env) and both Compose files on subsequent starts. The `worker` profile
is optional; enable it only when queued work may execute. Protect the directory and include it and
the PostgreSQL database in backups. Host storage is not automatically replicated or backed up.

## Existing installation: migrate before rebuilding or recreating

1. Schedule maintenance, pause scheduled work and writes, and stop the old web app and any queue
   worker. Keep the existing Compose project name, database connection, and old container. Record
   its image ID, make a verified PostgreSQL backup, and save the credential-encryption key securely
   and separately. Do **not** run `up --build`, `down`, or remove the old app container yet.
2. Choose two private, separate **absolute** host paths: `BACKUP_DIR` (a new backup directory) and
   `AROVA_ATTACHMENTS_DIR` (the new persistent attachment directory). Ensure both attachment
   destinations are empty and neither is inside the source checkout. On a conventional one-app stack,
   capture its stopped container ID from the original Compose project, then copy out the bytes:

   ```bash
   # Set BACKUP_DIR and AROVA_ATTACHMENTS_DIR to NEW absolute directories first.
   (
     set -eu
     case "$BACKUP_DIR" in /*) ;; *) exit 1 ;; esac
     case "$AROVA_ATTACHMENTS_DIR" in /*) ;; *) exit 1 ;; esac
     checkout="$(pwd -P)"
     BACKUP_DIR="$(realpath -m "$BACKUP_DIR")"
     AROVA_ATTACHMENTS_DIR="$(realpath -m "$AROVA_ATTACHMENTS_DIR")"
     case "$BACKUP_DIR/" in "$checkout/"*|"$AROVA_ATTACHMENTS_DIR/"*) exit 1 ;; esac
     case "$AROVA_ATTACHMENTS_DIR/" in "$checkout/"*|"$BACKUP_DIR/"*) exit 1 ;; esac
     # mkdir (not -p) refuses existing destination paths.
     mkdir -m 700 "$BACKUP_DIR" "$AROVA_ATTACHMENTS_DIR"
     mkdir -m 700 "$BACKUP_DIR/attachments"
     APP_ID="$(docker compose --env-file .env -f deploy/docker-compose.yml ps -a -q app)"
     # One stopped app container ID from the original project, never a running app.
     case "$APP_ID" in ""|*[!0-9a-f]*) exit 1 ;; esac
     test "$(docker inspect --format '{{.State.Running}}' "$APP_ID")" = false
     docker cp "$APP_ID:/app/.data/attachments/." "$BACKUP_DIR/attachments/"
     cp -a "$BACKUP_DIR/attachments/." "$AROVA_ATTACHMENTS_DIR/"
     diff -qr --no-dereference "$BACKUP_DIR/attachments" "$AROVA_ATTACHMENTS_DIR"
   )
   ```

   Stop on any failure; the subshell exits nonzero rather than proceeding to a partial copy. If `docker cp` reports the directory
   does not exist, investigate; proceed with an empty directory only if there were genuinely no
   uploaded files or referenced attachments. Never treat a failed copy as a successful empty backup.
3. With the old app still stopped, restore-test the database and backup; finish any reviewed schema
   upgrade per [the always-on guide](ALWAYS-ON.md). Make sure the Docker daemon can access the
   persistent directory without granting broad access. Export the path, build the candidate image
   (build alone does not recreate the old container) and run the checker in a one-off container with
   the overlay. The existing database must already be running and its schema ready.

   ```bash
   export AROVA_ATTACHMENTS_DIR    # previously selected absolute host directory
   docker compose --env-file .env -f deploy/docker-compose.yml \
     -f deploy/docker-compose.attachments.yml build app
   docker compose --env-file .env -f deploy/docker-compose.yml \
     -f deploy/docker-compose.attachments.yml run --rm --no-deps -T \
     --entrypoint node app scripts/attachments-check.ts
   ```

   The check must exit 0. It compares each stored message reference with the mounted file and its
   expected size; a checksum comparison or verified backup is still necessary for content integrity.
   Resolve any reported failure before replacing the old container. Preserve backups and old image.
   A JSON workspace export/import is **not** an attachment backup: file bytes are not included. New
   exports and restores (including legacy v1 JSON) retain descriptive omission metadata without
   installing usable attachment references. Previously imported workspaces can already have unresolved
   references; this change does not modify their existing rows or recover missing bytes. Do not assume
   such a failure is caused by the new mount or silently discard existing references.
4. When both database and attachment checks pass, start the new services with the same overlay.
   Enable the worker profile only after reviewing existing queued jobs (see the always-on guide).
   Verify representative attachment previews/downloads and keep the old image and backup until
   satisfied.

   ```bash
   docker compose --env-file .env -f deploy/docker-compose.yml \
     -f deploy/docker-compose.attachments.yml --profile worker up -d
   ```

If the new installation fails its preflight, stop and restore the missing bytes to a verified
directory. Do not delete the database references or volume to make startup green. Restore backups
to separate storage, verify both the database and attachment files, and switch over deliberately.
If bytes have already been lost and no backup exists, report that explicitly; this overlay does not
reconstruct them. An older image built from a checkout containing `.data` may itself contain a stale
copy of uploads; treat such images and backups as private data. New image builds exclude `.data/`.

## Rehearse recovery, not just container recreation

With all application writers stopped, a PostgreSQL custom-format archive (`pg_dump --format=custom`)
and a private copy of the attachment directory should be taken together. Validate the archive and
attachment checksums before and after copying. Restore the archive with `pg_restore --exit-on-error
--single-transaction` into a **new empty database on separate storage**; do not apply `--clean` or
overwrite an existing installation to test a backup. Review roles/ownership, privileges, the exact
database/schema version and your separate credential-encryption key for the intended recovery target.
Keep the scheduler and queue worker stopped while verifying representative records and attachment
references, content and checksums, including running the attachment checker against the restored
database and restored directory. Resume external work only after reviewing pending jobs.

The disposable GitHub-hosted deployment smoke exercises this flow with a synthetic database archive,
attachment checksum and separate recovery volume/directory. It verifies representative restored
rows and attachment metadata, schema readiness and the strict attachment check without starting
the restored app or queue worker. This is a CI rehearsal, not a backup of any installation or proof
that your backups, encryption keys, custom roles, migration path or recovery time are sufficient.

## Upload batches

The upload route validates every part before creating files. Successful responses contain references only after the complete batch has been written and closed. On an ordinary write failure the route unlinks files it exclusively created for that request, including a partially written file, without touching older files. A process crash, filesystem failure, or interruption after persistence but before the client receives the response can still leave unreferenced bytes; this is not a distributed transaction or an automatic garbage collector.
