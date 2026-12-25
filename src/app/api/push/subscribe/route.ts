import { readTextWebhookBody } from "@/lib/channels/text-webhook-body";
import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { pushSubscriptions } from "@/db/schema";
import { authorizeWorkspace } from "@/lib/workspace-access";
import { checkExpectedWorkspace, WORKSPACE_CONTEXT_HEADER } from "@/lib/workspace-context";
import { sameOrigin } from "@/lib/write-guard";

// Enough room for the maximum endpoint/two keys even with JSON string escaping.
const MAX_SUBSCRIPTION_BYTES = 16 * 1024;

export const dynamic = "force-dynamic";

/** Spec 56 — store this browser's subscription for the session's workspace (upsert by endpoint). */
export async function POST(request: NextRequest) {
  if (!sameOrigin(request.headers.get("origin"), request.nextUrl.host)) return NextResponse.json({ error: "Cross-origin subscription changes are refused." }, { status: 403 });
  const access = await authorizeWorkspace("write");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { workspaceId } = access;
  const expected = checkExpectedWorkspace(request.headers.get(WORKSPACE_CONTEXT_HEADER), workspaceId, process.env.REQUIRE_SIGNIN === "1");
  if (!expected.ok) return NextResponse.json({ code: expected.code, error: expected.error }, { status: expected.status });
  const admitted = await readTextWebhookBody(request, MAX_SUBSCRIPTION_BYTES);
  if (!admitted.ok) return NextResponse.json({ error: admitted.status === 413 ? "The subscription body exceeds 16 KiB." : "The subscription body is invalid." }, { status: admitted.status });
  const input = z.object({
    endpoint: z.string().url().max(1000),
    keys: z.object({ p256dh: z.string().min(1).max(500), auth: z.string().min(1).max(500) }),
  }).safeParse(await admitted.reader.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: "That is not a push subscription." }, { status: 400 });
  const ua = request.headers.get("user-agent")?.slice(0, 200) ?? "";
  // An endpoint is globally unique. An upsert may refresh its keys in the current
  // workspace, never silently move another workspace's endpoint into this one.
  const [subscription] = await db.insert(pushSubscriptions).values({ workspaceId, endpoint: input.data.endpoint, p256dh: input.data.keys.p256dh, auth: input.data.keys.auth, userAgent: ua })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { p256dh: input.data.keys.p256dh, auth: input.data.keys.auth, userAgent: ua },
      setWhere: eq(pushSubscriptions.workspaceId, workspaceId),
    }).returning({ id: pushSubscriptions.id });
  if (!subscription) return NextResponse.json({ error: "This browser subscription could not be registered in this workspace. Unsubscribe and enable notifications again." }, { status: 409 });
  return NextResponse.json({ ok: true });
}

/** Unsubscribe: the browser removed its own subscription. */
export async function DELETE(request: NextRequest) {
  if (!sameOrigin(request.headers.get("origin"), request.nextUrl.host)) return NextResponse.json({ error: "Cross-origin subscription changes are refused." }, { status: 403 });
  const access = await authorizeWorkspace("write");
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { workspaceId } = access;
  const expected = checkExpectedWorkspace(request.headers.get(WORKSPACE_CONTEXT_HEADER), workspaceId, process.env.REQUIRE_SIGNIN === "1");
  if (!expected.ok) return NextResponse.json({ code: expected.code, error: expected.error }, { status: expected.status });
  const admitted = await readTextWebhookBody(request, MAX_SUBSCRIPTION_BYTES);
  if (!admitted.ok) return NextResponse.json({ error: admitted.status === 413 ? "The subscription body exceeds 16 KiB." : "The subscription body is invalid." }, { status: admitted.status });
  const input = z.object({ endpoint: z.string().url().max(1000) }).safeParse(await admitted.reader.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: "A valid endpoint is required." }, { status: 400 });
  // Missing or unowned endpoints are a no-op; do not reveal another workspace's subscription.
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.workspaceId, workspaceId), eq(pushSubscriptions.endpoint, input.data.endpoint)));
  return NextResponse.json({ ok: true });
}
