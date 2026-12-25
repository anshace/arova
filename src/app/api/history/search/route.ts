import { sql } from "drizzle-orm";
import { db } from "@/db";
import { historyRequest, readConversation } from "@/lib/conversation-history";
import { sameOrigin } from "@/lib/write-guard";
import { authorizeWorkspace } from "@/lib/workspace-access";
import { checkExpectedWorkspace, WORKSPACE_CONTEXT_HEADER } from "@/lib/workspace-context";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const limit = 4096;

function error(status: number, message: string) {
  return Response.json({ error: message }, { status, headers });
}

// POST keeps user input out of URLs and browser history. This operation requires read,
// not write, access. The displayed workspace is a precondition, not authorization.
export async function POST(request: Request) {
  if (!sameOrigin(request.headers.get("origin"), new URL(request.url).host)) {
    return error(403, "Use the same-origin conversation search.");
  }
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") {
    return error(415, "Send the search as a URL-encoded form.");
  }

  const access = await authorizeWorkspace("read");
  if (!access.ok) return error(access.status, access.error);
  const context = checkExpectedWorkspace(request.headers.get(WORKSPACE_CONTEXT_HEADER), access.workspaceId, true);
  if (!context.ok) return Response.json({ error: context.error, code: context.code }, { status: context.status, headers });

  const stream = request.body?.getReader();
  if (!stream) return error(400, "Search details required.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void stream.cancel().catch(() => {});
        return error(413, "Search details are too long.");
      }
      chunks.push(value);
    }
  } catch {
    return error(400, "Could not read the search form.");
  } finally {
    stream.releaseLock();
  }

  const input = historyRequest(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
  if (!input.success) return error(400, "Choose a conversation and enter 2 to 160 characters, or choose a saved record.");
  try {
    const result = await db.transaction(async tx => {
      await tx.execute(sql`set local statement_timeout = '2500ms'`);
      return readConversation(tx, access.workspaceId, input.data);
    }, { accessMode: "read only" });
    return Response.json({ workspaceId: access.workspaceId, ...result }, { headers });
  } catch {
    return error(503, "Saved history could not be read in time. Try again.");
  }
}
