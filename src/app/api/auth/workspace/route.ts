import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/db";
import { readActor, sessionCookie } from "@/lib/auth-sessions";
import { switchAuthenticatedWorkspace } from "@/lib/auth-restore-lifecycle";
import { sameOrigin } from "@/lib/write-guard";
import { checkExpectedWorkspace, WORKSPACE_CONTEXT_HEADER } from "@/lib/workspace-context";
import { readRestoreJson } from "@/lib/restore-plan";

export const dynamic = "force-dynamic";

/** No caller-supplied actor or role: switch the exact currently authenticated browser session
 * only between its user's live memberships, with a source context precondition. */
export async function POST(request: NextRequest) {
  if (!sameOrigin(request.headers.get("origin"), request.nextUrl.host)) return NextResponse.json({ error: "Cross-origin workspace switching is refused." }, { status: 403 });
  if (process.env.REQUIRE_SIGNIN !== "1") return NextResponse.json({ error: "Workspace selection requires a required-sign-in server." }, { status: 409 });
  const actor = await readActor();
  if (!actor) return NextResponse.json({ error: "Sign in before switching workspaces." }, { status: 401 });
  const expected = checkExpectedWorkspace(request.headers.get(WORKSPACE_CONTEXT_HEADER), actor.workspaceId, true);
  if (!expected.ok) return NextResponse.json({ code: expected.code, error: expected.error }, { status: expected.status });
  const body = await readRestoreJson(request, 4096).catch(() => null) as { workspaceId?: unknown } | null;
  if (typeof body?.workspaceId !== "string") return NextResponse.json({ error: "Select a valid workspace." }, { status: 400 });
  const token = (await cookies()).get(sessionCookie)?.value;
  try {
    const result = await switchAuthenticatedWorkspace(db, actor, token, body.workspaceId.toLowerCase());
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    const response = NextResponse.json({ ok: true, workspaceId: result.workspaceId }, { headers: { "Cache-Control": "private, no-store" } });
    if (!result.unchanged) {
      // Rotation invalidates the old token. Do not reset the signed-in session's absolute expiry.
      response.cookies.set(sessionCookie, result.token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", expires: result.expiresAt, path: "/" });
    }
    return response;
  } catch {
    console.error("Workspace selection failed.");
    return NextResponse.json({ error: "Could not switch workspaces. Refresh the page or sign in again." }, { status: 500 });
  }
}
