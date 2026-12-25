import { receiveCompletionStream, type CompletionStreamInput } from "./model-gateway.ts";

type ChatReply = { content: string; kind: string; metadata: Record<string, unknown> };

type ChatStreamInput = CompletionStreamInput & {
  /** Provider and actual selected memory, consult or handoff context. */
  metadata: Record<string, unknown>;
  persistInterrupted: (reply: ChatReply) => Promise<unknown>;
  noteStopped: () => Promise<unknown>;
};

/** Direct and handed replies share interruption semantics. A stop before any text leaves an
 * audit rather than a fake assistant message; partial text is stored and never treated as a
 * completed answer. The shared receiver has already accounted for the observed completion. */
export async function receiveChatCompletion(input: ChatStreamInput): Promise<{ text: string; finish: string } | null> {
  const { status, text, finish } = await receiveCompletionStream(input);
  if (status === "completed") return { text, finish };
  const partial = text.trim(), stopped = status === "cancelled";
  if (partial) {
    await input.persistInterrupted({
      content: partial,
      kind: "message",
      metadata: { ...input.metadata, incomplete: true, ...(stopped ? { stopped: true } : {}) },
    });
  } else if (stopped) {
    await input.noteStopped();
  } else {
    await input.persistInterrupted({
      content: "The provider did not return a complete reply. No reply text arrived.",
      kind: "provider_error",
      metadata: input.metadata,
    });
  }
  return null;
}
