import { estimateTokens, readSseText } from "./model-gateway.ts";

type InterruptedReport = {
  status: "FAILED" | "CANCELLED";
  summary: string;
  reply: { content: string; kind: string; metadata: Record<string, unknown> };
};

type BriefReportInput = {
  /** Resolves only to a successful completion response; the caller's abort reaches this request. */
  request: () => Promise<Response>;
  onText: (text: string) => void;
  stopped: () => boolean;
  inputTokens: number;
  metadata: Record<string, unknown>;
  partialContext: Record<string, unknown>;
  recordUsage: (input: number, output: number, exact: boolean) => Promise<unknown>;
  persistInterrupted: (report: InterruptedReport) => Promise<unknown>;
};

/**
 * Receive a lead's final report without losing deltas already shown to the reader. An interrupted
 * report is stored once, labelled as partial (or absent), and never passed on as a finished report.
 * A successful HTTP response earns one usage record even if its body fails later. Before that,
 * there is no evidence of a started completion: do not charge a fabricated failure notice.
 */
export async function receiveBriefReport(input: BriefReportInput): Promise<{ text: string; finish: string } | null> {
  let text = "", finish = "", failed = false, began = false;
  const counts: { usage: { input: number; output: number } | null } = { usage: null };
  if (!input.stopped()) {
    try {
      const response = await input.request();
      began = true;
      const result = await readSseText(response, delta => {
        text += delta;
        input.onText(delta);
      }, input.stopped, usage => { counts.usage = usage; });
      text = result.text;
      finish = result.finish;
      counts.usage = result.usage;
    } catch {
      // Provider/network exceptions can contain request or upstream body details. Persist a
      // bounded, truthful notice rather than the raw exception, keeping any text that did arrive.
      failed = true;
    }
  }

  if (began) {
    const usage = counts.usage;
    await input.recordUsage(usage?.input ?? input.inputTokens, usage?.output ?? estimateTokens(text), Boolean(usage));
  }

  const stopped = input.stopped();
  if (!stopped && !failed && text.trim()) return { text, finish };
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
