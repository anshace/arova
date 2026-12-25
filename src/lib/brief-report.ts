import { receiveCompletionStream, type CompletionStreamInput } from "./model-gateway.ts";

type InterruptedReport = {
  status: "FAILED" | "CANCELLED";
  summary: string;
  reply: { content: string; kind: string; metadata: Record<string, unknown> };
};

type BriefReportInput = CompletionStreamInput & {
  metadata: Record<string, unknown>;
  partialContext: Record<string, unknown>;
  persistInterrupted: (report: InterruptedReport) => Promise<unknown>;
};

/**
 * Receive a lead's final report without losing deltas already shown to the reader. An interrupted
 * report is stored once, labelled as partial (or absent), and never passed on as a finished report.
 * A successful HTTP response earns one usage record even if its body fails later. Before that,
 * there is no evidence of a started completion: do not charge a fabricated failure notice.
 */
export async function receiveBriefReport(input: BriefReportInput): Promise<{ text: string; finish: string } | null> {
  const { status, text, finish } = await receiveCompletionStream(input);
  if (status === "completed") return { text, finish };
  const stopped = status === "cancelled";
  const partial = text.trim();
  await input.persistInterrupted({
    status: stopped ? "CANCELLED" : "FAILED",
    summary: stopped
      ? partial ? "The reader stopped the report; what arrived is stored and marked partial." : "The reader stopped while waiting for the report. No report text arrived."
      : partial ? "The report did not complete; what arrived is stored and marked partial." : "The report did not complete. No report text arrived.",
    reply: {
      content: partial || (stopped ? "Stopped while waiting for the report. No report text arrived." : "The provider did not return a complete report. No report text arrived."),
      kind: partial ? "message" : stopped ? "channel_gap" : "provider_error",
      metadata: { ...input.metadata, ...(partial ? { ...input.partialContext, incomplete: true } : {}), ...(stopped ? { stopped: true } : {}) },
    },
  });
  return null;
}
