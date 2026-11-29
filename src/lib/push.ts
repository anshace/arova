/**
 * Spec 56 — the push surface. Web Push over the `web-push` package, VAPID keys from env
 * (PUSH_VAPID_PUBLIC_KEY / PUSH_VAPID_PRIVATE_KEY / PUSH_VAPID_SUBJECT). The payload is public
 * surface — a title, a sentence and a link — never message bodies; the board is where content
 * lives. Gone subscriptions (404/410) are deleted, not retried.
 */
import * as webpush from "web-push";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { pushSubscriptions } from "@/db/schema";

export function pushConfigured(): boolean {
  return Boolean(process.env.PUSH_VAPID_PUBLIC_KEY && process.env.PUSH_VAPID_PRIVATE_KEY);
}

export function pushPublicKey(): string | null {
  return pushConfigured() ? process.env.PUSH_VAPID_PUBLIC_KEY! : null;
}

function configured(): Record<string, never> | null {
  if (!pushConfigured()) return null;
  webpush.setVapidDetails(process.env.PUSH_VAPID_SUBJECT || "mailto:arova@localhost", process.env.PUSH_VAPID_PUBLIC_KEY!, process.env.PUSH_VAPID_PRIVATE_KEY!);
  return {};
}

export async function sendPush(workspaceId: string, notification: { title: string; body: string; url?: string }): Promise<number> {
  if (!configured()) return 0;
  const subs = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.workspaceId, workspaceId));
  let sent = 0;
  for (const sub of subs) {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify({ title: notification.title, body: notification.body, url: notification.url ?? "/" }), { timeout: 8000 });
      sent++;
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.workspaceId, workspaceId), eq(pushSubscriptions.endpoint, sub.endpoint)));
      } else {
        console.error(`push to ${sub.endpoint.slice(0, 60)} failed: ${error instanceof Error ? error.message.slice(0, 120) : "unknown"}`);
      }
    }
  }
  return sent;
}
