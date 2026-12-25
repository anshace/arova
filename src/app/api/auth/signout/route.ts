import { NextRequest, NextResponse } from "next/server";
import { signOut } from "@/lib/auth-sessions";
import { sameOrigin } from "@/lib/write-guard";

export const dynamic = "force-dynamic";

/** Ending the session deletes the stored hash, so the token dies on the server, not just in the browser. */
export async function POST(request: NextRequest) {
  // Logout mutates the current browser's session. Use the same origin check as other write
  // routes; native clients with no Origin retain their existing cookie-based behavior.
  if (!sameOrigin(request.headers.get("origin"), request.nextUrl.host)) {
    return NextResponse.json({ error: "Cross-origin sign-out is refused." }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
  }
  await signOut();
  return NextResponse.redirect(new URL("/", request.url), { status: 303, headers: { "Cache-Control": "private, no-store" } });
}
