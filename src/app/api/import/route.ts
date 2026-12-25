import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/db";
import { readActor, sessionCookie } from "@/lib/auth-sessions";
import { attachmentRestoreNote } from "@/lib/portable-attachments";
import { authenticatedRestoreAvailability } from "@/lib/restore-availability";
import { sameOrigin } from "@/lib/write-guard";
import { checkExpectedWorkspace, WORKSPACE_CONTEXT_HEADER } from "@/lib/workspace-context";
import { buildRestorePlan, readRestoreJson, RestoreInputError } from "@/lib/restore-plan";
import { persistRestorePlan } from "@/lib/restore-persist";
import { createRestoredWorkspace } from "@/lib/auth-restore-lifecycle";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Restore a supported full JSON snapshot atomically into a NEW paused workspace. Old ids,
 * activation state, executable metadata and storage references never become live permissions. */
export async function POST(request: NextRequest) {
  if (!sameOrigin(request.headers.get("origin"), request.nextUrl.host)) return NextResponse.json({ error: "Cross-origin workspace restore is refused." }, { status: 403 });
  const actor = await readActor();
  if (!actor || actor.role !== "owner") return NextResponse.json({ error: "Only a signed-in owner can import a workspace." }, { status: 403 });
  const availability = authenticatedRestoreAvailability(process.env.REQUIRE_SIGNIN === "1", actor.role);
  if (!availability.available) return NextResponse.json({ error: availability.reason }, { status: 409 });
  const expected = checkExpectedWorkspace(request.headers.get(WORKSPACE_CONTEXT_HEADER), actor.workspaceId, true);
  if (!expected.ok) return NextResponse.json({ code: expected.code, error: expected.error }, { status: expected.status });
  const token = (await cookies()).get(sessionCookie)?.value;
  if (!token) return NextResponse.json({ error: "An active owner session is required." }, { status: 403 });
  try {
    const plan = buildRestorePlan(await readRestoreJson(request));
    const coverage = plan.attachmentCoverage;
    const history = plan.omittedHistory;
    const result = await createRestoredWorkspace(db, actor, token, {
      name: plan.name, timezone: plan.timezone, messageCount: plan.messages.length,
      // Only counts; no imported contents or raw user/session identifiers in this audit detail.
      attachmentOmissions: coverage.omittedReferences, historyOmissions: history.stepsWithoutRun + history.supersededMemoryLinks,
    }, (tx, workspaceId) => persistRestorePlan(tx, workspaceId, plan));
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({
      ok: true, workspaceId: result.workspaceId, sourceWorkspaceId: result.sourceWorkspaceId, attachmentCoverage: coverage, omittedHistory: history,
      note: "Restored into a separate paused workspace. Your current workspace is unchanged. Choose the restored workspace in Settings to review it. " +
        "Imported agents, routines, goals, watches and skills cannot start work automatically. Channels, triggers, credentials, approvals, jobs and sessions were not imported. " +
        attachmentRestoreNote(coverage) +
        (history.stepsWithoutRun || history.supersededMemoryLinks ? " The export's historical window omitted " + history.stepsWithoutRun + " run step(s) without a run and " + history.supersededMemoryLinks + " older memory link(s)." : ""),
    }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof RestoreInputError) return NextResponse.json({ error: error.message }, { status: 400 });
    // An import is entirely inside the transaction; don't echo the driver's query/parameter text.
    console.error("Workspace restore failed; transaction did not complete.");
    return NextResponse.json({ error: "Workspace restore did not complete. Nothing was restored; check the export and try again." }, { status: 500 });
  }
}
