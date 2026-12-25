import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { timingSafeEqual } from "node:crypto";
import { db } from "@/db";
import { channels, messages, teams } from "@/db/schema";
import { enqueueJob } from "@/lib/work-queue";

export const dynamic = "force-dynamic";

/**
 * Spec 49 — Telegram ingress. Telegram's webhook secret token header is compared against the
 * channel's own inbound token; only that verified connection can accept its configured chat id.
 * The text becomes the same
 * durable trigger_brief job the other doors use. Idempotency is Telegram's update_id on the job's
 * idempotency key, so a redelivered webhook is a no-op, not a second brief.
 */
function tokenMatches(a: string, b: string | null): boolean {
  if (!b) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const unauthorized = () => NextResponse.json({ error: "Telegram credentials or chat did not verify." }, { status: 401, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: NextRequest) {
  const secret = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!secret) return unauthorized();
  // Chat destinations can repeat across workspaces. Select by the exact enabled credential
  // before parsing the update, and fail closed on an absent/ambiguous connection.
  let candidates: (typeof channels.$inferSelect)[];
  try {
    candidates = await db.select().from(channels)
      .where(and(eq(channels.kind, "telegram"), eq(channels.token, secret), eq(channels.enabled, true))).limit(2);
  } catch {
    // Some driver errors include query parameters; never log the supplied credential.
    console.error("Telegram connection lookup failed.");
    return NextResponse.json({ error: "Telegram connection lookup is temporarily unavailable." }, { status: 503 });
  }
  const [channel] = candidates;
  if (candidates.length !== 1 || !channel || !tokenMatches(secret, channel.token)) return unauthorized();

  const payload = await request.json().catch(() => null) as { update_id?: number; message?: { chat?: { id?: number | string }; text?: string; from?: { id?: number } } } | null;
  const chatId = payload?.message?.chat?.id;
  const validChatId = typeof chatId === "number" && Number.isSafeInteger(chatId) || typeof chatId === "string" && /^-?\d{1,20}$/.test(chatId);
  if (!payload || !validChatId) return NextResponse.json({ ok: true, ignored: true });
  if (String(chatId) !== channel.target) return unauthorized();
  const text = typeof payload.message?.text === "string" ? payload.message.text.replace(/^\/+/, "").trim() : "";
  if (!text) return NextResponse.json({ ok: true, ignored: true });

  if (!channel.teamId) return NextResponse.json({ ok: true, refused: "The channel maps to no organisation yet." });
  const [team] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, channel.teamId), eq(teams.workspaceId, channel.workspaceId))).limit(1);
  if (!team) return NextResponse.json({ ok: true, refused: "The channel maps to no organisation yet." });

  await db.insert(messages).values({ workspaceId: channel.workspaceId, teamId: team.id, role: "user", content: text.slice(0, 4000), kind: "message", metadata: { viaTelegram: channel.name, chatId } });
  const enqueued = await enqueueJob({
    workspaceId: channel.workspaceId,
    kind: "trigger_brief",
    subjectId: channel.id,
    payload: { teamId: team.id, label: `telegram:${channel.name}`, text: text.slice(0, 4000), key: `telegram:${payload.update_id ?? Date.now()}` },
    idempotencyKey: `telegram:${channel.id}:${payload.update_id ?? Date.now()}`,
    createdBy: "telegram",
  });
  return NextResponse.json({ ok: true, queued: !enqueued.deduplicated, jobId: enqueued.id }, { status: 202 });
}
