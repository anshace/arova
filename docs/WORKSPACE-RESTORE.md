# Supported workspace restore

Full and audit JSON exports remain available in Settings and the registry. A full v1 JSON export
contains supported workspace records, not a disk/database backup. It may contain private message
text. Attachment bytes, vault credentials, channel connections, trigger tokens, approvals, queued
jobs, sessions and live integrations are never restored. The audit-only format cannot be restored. Exported approval statuses are historical: `approvalEvidence.checkedAt` marks the exported rows' read-only effective/actionable snapshot. No exported approval is reactivated or restored.
The full export does not contain agent instructions or tool grants from existing seats.
Neither full nor audit JSON contains structured eval tasks, suites, results or suite-run history
(including recorded coverage and CI gate policy/verdict). Generic historical run and step text may
be included, but it cannot reconstruct those records or evidence. Preserve the operational database
backup for eval history; do not treat a restored workspace as having inherited the source's evals.

Restore is available to a **signed-in owner on a required-sign-in server (`REQUIRE_SIGNIN=1`)**.
Anonymous or optional-sign-in demo sessions may export JSON but cannot restore it, because their
workspace cookie is not a membership-only boundary.

## Restore into a separate workspace

1. In Settings, use **Export full JSON** to obtain a snapshot.
2. In Settings → Workspace, choose that JSON file under **Restore from a full export**. The server
   validates the supported v1 collections, input size and references before writing. A restore accepts
   at most 32 MiB JSON, 10,000 records per supported collection and 40,000 in total.
3. The destination, your new owner membership, its supported records and restore audit are committed
   together or not at all. The source workspace is not overwritten, and its current session remains
   selected. No memberships from the source are copied; you alone own the destination.
4. Under Settings → Account, choose the new workspace and press **Open selected workspace** to review
   it. The source stays available in the same selector. Switching reloads this tab; drafts and pane
   state are not carried across workspaces, and other browser sessions are not moved. A different
   tab that still displays the old workspace must refresh before taking action. A fresh sign-in can
   start at the most recently added active membership, following normal sign-in selection; the picker
   lets you return to any active workspace.
5. The restored workspace starts paused, with its agents paused and tool/MCP grants removed, routines,
   goals and watches disabled, and skills under review as drafts. In-flight runs are closed as
   historical records; imported messages are historical text rather than live action cards. Review
   settings and re-enable only the work you deliberately intend to run.

All restored IDs and references are remapped. Attachment omission descriptors are preserved without usable
storage references. Full JSON historically limits recent runs, steps, memories and skill versions;
historical steps without their run and missing older memory links are counted and reported, not
silently attached to other records. Original memory source IDs and executable message metadata are
not preserved. Skill histories are restored as drafts with consistent local version numbers; a
contradictory current version is refused rather than guessed. A rejected malformed or incomplete required collection makes no restore changes.
Use a fresh full export if validation refuses an old or incomplete file.

## Authenticated API clients

In required-sign-in mode, obtain the actual current workspace ID from `GET /api/board`.
Supply that displayed/intended ID as `x-arova-workspace` on workspace-context writes to
`/api/board`, `/api/upload`, `/api/transcribe`, `/api/push/subscribe`, `/api/import` and
`/api/auth/workspace`. This header is a consistency precondition, not authorization. The actual session
and current membership still determine access and role. Mismatched/missing context is refused with
409 `WORKSPACE_CHANGED`; refresh the board and review the intended action before retrying.
Legacy optional-sign-in demo writes may omit the header. New UI export links also include
`workspace=<displayed-id>` to refuse a stale download; existing export API calls without this
optional consistency query use the authenticated session's current workspace.

A successful import returns 201 with destination ID, source ID, attachment coverage and any historical
omission counts. It sets no workspace/session cookie. A signed-in member may use
`POST /api/auth/workspace` with JSON `{"workspaceId":"<active-membership-id>"}` and the same
source context header. Selecting a different authorized workspace rotates only that browser's
session token and preserves its absolute expiry. No foreign or removed membership is admitted.

## Exported integration diagnostics

Audit and full exports omit raw channel `lastError` values, representing a recorded error with a fixed omission marker. Delivery counters, last status, timestamps and the redacted target host remain. For recorded `digest.sent` events the two known producer formats become fixed success/failure descriptions; unknown formats report an unknown outcome. Full exports similarly omit watch `lastError` and replace the body/error evidence of system watch-failure attention items; the severity, status, timestamps and watch/job references are retained. Delivery-log rows, queue error details, and raw connection configuration are not exported as collections. The operational database and troubleshooting views are unchanged; restoration uses the same supported workspace records, not connection diagnostics.

These field-level projections are **not** a general scrub of historical text. Chat, reports, observations, saved URLs, activity descriptions and other free-form records may still contain private material. Review either format before sharing it.
