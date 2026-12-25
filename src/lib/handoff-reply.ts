import { receiveUnaryCompletion, type UnaryCompletionInput } from "./model-gateway.ts";

type HandoffInput = UnaryCompletionInput & { metadata: Record<string, unknown> };

/** A unary handoff answers as the actual receiving seat, or leaves an honest notice. The
 * shared unary receiver accounts only for an observed completion and keeps exceptions private. */
export async function receiveUnaryHandoff(input: HandoffInput): Promise<{ content: string; kind: string; metadata: Record<string, unknown> }> {
  const result = await receiveUnaryCompletion(input);
  if (result.status === "failed") return {
    content: "The receiving teammate's provider did not return a usable reply.",
    kind: "provider_error",
    metadata: input.metadata,
  };
  const truncated = result.finish === "length";
  return { content: result.text, kind: "message", metadata: { ...input.metadata, ...(truncated ? { incomplete: true, truncated: true } : {}) } };
}
