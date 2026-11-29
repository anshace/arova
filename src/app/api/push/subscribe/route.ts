import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { pushSubscriptions } from "@/db/schema";
import { readActor } from "@/lib/auth-sessions";
import { cookieName } from "@/lib/board-core";

export const dynamic = "force-dynamic";

/** Spec 56 — store this browser's subscription for the session's workspace (upsert by endpoint). */
export async function POST(request: NextRequest) {
  const actor = await readActor();
  const workspaceId = actor?.workspaceId ?? (await cookies()).get(cookieName)?.value;
  if (!workspaceId) return NextResponse.json({ error: "Workspace session missing." }, { status: 401 });
  const input = z.object({
    endpoint: z.string().url().max(1000),
    keys: z.object({ p256dh: z.string().min(1).max(500), auth: z.string().min(1).max(500) }),
  }).safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: "That is not a push subscription." }, { status: 400 });
  const ua = request.headers.get("user-agent")?.slice(0, 200) ?? "";
  await db.insert(pushSubscriptions).values({ workspaceId, endpoint: input.data.endpoint, p256dh: input.data.keys.p256dh, auth: input.data.keys.auth, userAgent: ua })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { p256dh: input.data.keys.p256dh, auth: input.data.keys.auth, workspaceId, userAgent: ua } });
  return NextResponse.json({ ok: true });
}

/** Unsubscribe: the browser removed its own subscription. */
export async function DELETE(request: NextRequest) {
  const body = await request.json().catch(() => ({})) as { endpoint?: string };
  if (!body.endpoint) return NextResponse.json({ error: "No endpoint given." }, { status: 400 });
  await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, body.endpoint));
  return NextResponse.json({ ok: true });
}
