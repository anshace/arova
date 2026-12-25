import { readTextWebhookBody } from "@/lib/channels/text-webhook-body";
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
 * durable trigger_brief job the other doors use. A channel-scoped update_id claims both the
 * queued brief and its inbound message in one transaction, so redelivery adds neither twice.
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

  const admitted = await readTextWebhookBody(request);
  if (!admitted.ok) return NextResponse.json({ error: admitted.status === 413 ? "The Telegram update exceeds 1 MiB." : "The Telegram update body is invalid." }, { status: admitted.status });
  const payload = await admitted.reader.json().catch(() => null) as { update_id?: number; message?: { chat?: { id?: number | string }; text?: string; from?: { id?: number } } } | null;
  const chatId = payload?.message?.chat?.id;
  const validChatId = typeof chatId === "number" && Number.isSafeInteger(chatId) || typeof chatId === "string" && /^-?\d{1,20}$/.test(chatId);
  if (!payload || !validChatId) return NextResponse.json({ ok: true, ignored: true });
  if (String(chatId) !== channel.target) return unauthorized();
  const text = typeof payload.message?.text === "string" ? payload.message.text.replace(/^\/+/, "").trim() : "";
  if (!text) return NextResponse.json({ ok: true, ignored: true });
  // Telegram supplies a positive integer update_id for every Update. A missing or imprecise
  // identifier cannot be safely acknowledged as new work (and a timestamp is not a retry key).
  const updateId = payload.update_id;
  if (typeof updateId !== "number" || !Number.isSafeInteger(updateId) || updateId <= 0) {
    return NextResponse.json({ error: "The Telegram update identifier is invalid." }, { status: 400 });
  }

  if (!channel.teamId) return NextResponse.json({ ok: true, refused: "The channel maps to no organisation yet." });
  const [team] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, channel.teamId), eq(teams.workspaceId, channel.workspaceId))).limit(1);
  if (!team) return NextResponse.json({ ok: true, refused: "The channel maps to no organisation yet." });

  const idempotencyKey = `telegram:${channel.id}:${updateId}`;
  const content = text.slice(0, 4000);
  try {
    const enqueued = await db.transaction(async tx => {
      // The unique queue occurrence claim serializes concurrent redeliveries. Both the job
      // and its visible message must commit together, so a worker cannot see partial admission.
      const job = await enqueueJob({
        workspaceId: channel.workspaceId,
        kind: "trigger_brief",
        subjectId: channel.id,
        payload: { teamId: team.id, label: `telegram:${channel.name}`, text: content, key: idempotencyKey },
        idempotencyKey,
        createdBy: "telegram",
      }, tx);
      if (!job.id) throw new Error("The Telegram queue claim could not be confirmed.");
      if (!job.deduplicated) {
        await tx.insert(messages).values({ workspaceId: channel.workspaceId, teamId: team.id, role: "user", content, kind: "message", metadata: { viaTelegram: channel.name, chatId } });
      }
      return job;
    });
    return NextResponse.json({ ok: true, queued: !enqueued.deduplicated, jobId: enqueued.id }, { status: 202 });
  } catch {
    // No confirmed admission: a retry uses the same claim, without exposing row contents.
    return NextResponse.json({ error: "Telegram update persistence is temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
