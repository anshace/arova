// These endpoints carry normalized JSON text events, never attachment bytes. This is Arova's
// generous envelope allowance, not a claim about any provider's maximum delivery size.
export const MAX_SIGNED_WEBHOOK_BYTES = 1024 * 1024;

type SignedBodyResult =
  | { ok: true; bytes: Uint8Array<ArrayBuffer> }
  | { ok: false; status: 400 | 413 };

function stopBody(body: ReadableStream<Uint8Array<ArrayBuffer>> | null): void {
  if (body) void body.cancel().catch(() => {});
}

/** Keep exact received bytes for signature verification; never rebuild a body from parsed JSON. */
export async function readSignedBody(request: Pick<Request, "headers" | "body">, maxBytes = MAX_SIGNED_WEBHOOK_BYTES): Promise<SignedBodyResult> {
  const declared = request.headers.get("content-length");
  const length = declared === null ? null : Number(declared);
  if (declared !== null && !/^\d+$/.test(declared)) {
    stopBody(request.body);
    return { ok: false, status: 400 };
  }
  if (length !== null && length > maxBytes) {
    stopBody(request.body);
    return { ok: false, status: 413 };
  }
  if (!request.body) return { ok: false, status: 400 };

  let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;
  // Grow a single byte buffer only up to the cap, rather than retaining an unbounded chunk list.
  let storage = new Uint8Array(0), received = 0;
  try {
    reader = request.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > maxBytes - received) {
        void reader.cancel().catch(() => {});
        return { ok: false, status: 413 };
      }
      const nextSize = received + value.byteLength;
      if (length !== null && nextSize > length) {
        void reader.cancel().catch(() => {});
        return { ok: false, status: 400 };
      }
      if (nextSize > storage.length) {
        const grown = new Uint8Array(Math.min(maxBytes, Math.max(nextSize, 4096, storage.length * 2)));
        grown.set(storage.subarray(0, received));
        storage = grown;
      }
      storage.set(value, received);
      received = nextSize;
    }
    if (length !== null && received !== length) return { ok: false, status: 400 };
    return { ok: true, bytes: storage.subarray(0, received) };
  } catch {
    if (reader) void reader.cancel().catch(() => {});
    return { ok: false, status: 400 };
  } finally {
    reader?.releaseLock();
  }
}

/** Parse only a valid UTF-8 JSON object for channel lookup; no internal diagnostics are returned. */
export function parseSignedJsonObject(bytes: Uint8Array<ArrayBuffer>): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}
