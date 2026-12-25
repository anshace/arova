import type { ModelMessage } from "./model-gateway.ts";

export const UNANSWERED_CONSULTATION_REQUEST = "The lead returned another consultation request instead of an answer. No additional teammate was asked.";

export type ConsultFailure = { name: string; question: string };

type Consultation = { status: "answered"; answer: string } | { status: "unavailable"; failure: ConsultFailure } | { status: "stopped" };

/** A consultation can fail without changing the lead's own authorization to answer. A genuine
 * user stop is different: it must never turn into a fresh lead model request. */
export async function attemptConsultation(input: {
  name: string; question: string; request: () => Promise<string>; stopped?: () => boolean;
}): Promise<Consultation> {
  if (input.stopped?.()) return { status: "stopped" };
  try {
    const answer = await input.request();
    if (input.stopped?.()) return { status: "stopped" };
    if (answer.trim()) return { status: "answered", answer };
  } catch { /* Upstream errors are not teammate evidence. */ }
  if (input.stopped?.()) return { status: "stopped" };
  return { status: "unavailable", failure: { name: input.name, question: input.question } };
}

export function consultationNotice(failure: ConsultFailure): string {
  const name = failure.name.replace(/\s+/g, " ").trim() || "The teammate";
  return name + " did not provide an answer. No contribution from that teammate is used.";
}

export function consultationFailureMessages(chat: ModelMessage[], failure: ConsultFailure | null): ModelMessage[] {
  return failure ? [...chat, {
    role: "user",
    content: consultationNotice(failure) + " Answer the original request using only your own available, authorized context. Do not claim that this teammate answered.",
  }] : chat;
}

/** The notice is application-authored, not a model output or a claim of successful consultation. */
export function withConsultationFailure<T extends { content: string; metadata: Record<string, unknown> }>(reply: T, failure: ConsultFailure | null): T {
  return failure ? {
    ...reply,
    content: consultationNotice(failure) + "\n\n" + reply.content,
    metadata: { ...reply.metadata, consultationFailed: failure },
  } : reply;
}
