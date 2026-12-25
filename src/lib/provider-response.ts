/** Bound decoded provider response bytes before JSON or SSE parsing. Truncated documents are
 * never valid evidence, even if their beginning looked like a successful response. */
export const PROVIDER_RESPONSE_MAX_BYTES = 1_048_576;
export class ProviderResponseTooLargeError extends Error {
  constructor() { super("Provider response exceeded the 1 MiB byte limit"); this.name = "ProviderResponseTooLargeError"; }
}
export async function readBoundedProviderText(res: Response): Promise<string> {
  if (Number(res.headers.get("content-length")) > PROVIDER_RESPONSE_MAX_BYTES) {
    void res.body?.cancel().catch(() => {});
    throw new ProviderResponseTooLargeError();
  }
  const reader = res.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        complete = true;
        return text + decoder.decode();
      }
      received += value.byteLength;
      if (received > PROVIDER_RESPONSE_MAX_BYTES) throw new ProviderResponseTooLargeError();
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    // Initiate cancellation, but an uncooperative underlying stream must not delay refusal.
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

