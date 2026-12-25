import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { messages } from "@/db/schema";
import { earlierPage, HISTORY_PAGE_SIZE } from "@/lib/chat-ui";
import { authorizeWorkspace } from "@/lib/workspace-access";
import { checkExpectedWorkspace, WORKSPACE_CONTEXT_HEADER } from "@/lib/workspace-context";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

/** Message paging is a read, not a board mutation. Resolve the cursor from the current
 * workspace's stored row so sub-millisecond timestamps never round at the browser. */
export async function GET(request: Request) {
  const access = await authorizeWorkspace("read");
  if (!access.ok) return Response.json({ error: access.error }, { status: access.status, headers });
  const { workspaceId } = access;
  const context = checkExpectedWorkspace(request.headers.get(WORKSPACE_CONTEXT_HEADER), workspaceId, true);
  if (!context.ok) return Response.json({ code: context.code, error: context.error }, { status: context.status, headers });
  const id = z.string().uuid().safeParse(new URL(request.url).searchParams.get("beforeId"));
  if (!id.success) return Response.json({ error: "Select a saved message to load earlier history." }, { status: 400, headers });
  const earlier = await db.select().from(messages)
    .where(and(eq(messages.workspaceId, workspaceId), sql`(${messages.createdAt}, ${messages.id}) < (
      select anchor.created_at, anchor.id from messages as anchor
      where anchor.workspace_id = ${workspaceId} and anchor.id = ${id.data}
    )`))
    .orderBy(desc(messages.createdAt), desc(messages.id)).limit(HISTORY_PAGE_SIZE + 1);
  return Response.json({ workspaceId, ...earlierPage(earlier) }, { headers });
}
