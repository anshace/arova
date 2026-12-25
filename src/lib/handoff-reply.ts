import { completionText, estimateTokens, usageFromJson } from "./model-gateway.ts";

type HandoffInput = {
  /** Resolves only to a successful unary model completion response. */
  request: () => Promise<Response>;
  inputTokens: number;
  metadata: Record<string, unknown>;
  recordUsage: (input: number, output: number, exact: boolean) => Promise<unknown>;
};

/** A unary handoff answers as the actual receiving seat, or leaves an honest notice. Once the
 * provider responded successfully, account for that call even if its body is empty/unreadable;
 * never bill the failure notice or expose a raw upstream error. */
export async function receiveUnaryHandoff(input: HandoffInput): Promise<{ content: string; kind: string; metadata: Record<string, unknown> }> {
  const failed = () => ({
    content: "The receiving teammate's provider did not return a usable reply.",
    kind: "provider_error",
    metadata: input.metadata,
  });
  let response: Response;
  try { response = await input.request(); } catch { return failed(); }
  let body: unknown = null;
  try { body = await response.json(); } catch { /* No usable provider body. */ }
  let text = "";
  try { text = completionText(body); } catch { /* No usable assistant text. */ }
  const counted = usageFromJson(body);
  await input.recordUsage(counted?.input ?? input.inputTokens, counted?.output ?? estimateTokens(text), Boolean(counted));
  if (!text) return failed();
  const truncated = (body as { choices?: { finish_reason?: unknown }[] } | null)?.choices?.[0]?.finish_reason === "length";
  return { content: text, kind: "message", metadata: { ...input.metadata, ...(truncated ? { incomplete: true, truncated: true } : {}) } };
}
