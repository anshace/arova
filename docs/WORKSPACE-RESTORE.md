# Workspace restore availability

Full and audit JSON exports remain available. Authenticated workspace restore is temporarily unavailable while the workspace ownership, destination selection and transactional restore lifecycle are completed. The restore route fails closed before accepting the file or creating its data. Settings shows this same availability instead of presenting a working restore control.

JSON exports never contain attachment bytes. Keep the export and the actual source files separately. Portable attachment omission metadata is retained by the existing export/import format; it is not a backup of the bytes.

The availability gate is deliberately not a configuration option. A supported restore needs all of these together:

- An active signed-in owner session, with explicit destination ownership and membership-aware workspace selection (including return to the source).
- Complete bounded preflight and an all-or-nothing transaction for remapped destination rows, ownership and audit evidence.
- Dormant destination state: no enabled schedules, live runs, approval capabilities, connector credentials or other actions resumed from the file.
- Regression coverage for denied, stale or removed sessions, malformed/partial data, tenant isolation, and explicit workspace switching.

Do not remove the gate by simply restoring the old session/cookie behavior. The existing format and portable-attachment handling are retained for the verified implementation.
