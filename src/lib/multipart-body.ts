/** Media payload limits apply to the file bytes; allow a bounded multipart envelope as well. */
const MiB = 1024 * 1024;
const ENVELOPE_ALLOWANCE = MiB;
export const MAX_UPLOAD_FILE_BYTES = 10 * MiB;
export const MAX_UPLOAD_FILES = 4;
export const MAX_AUDIO_BYTES = 15 * MiB;
export const MAX_UPLOAD_BODY_BYTES = MAX_UPLOAD_FILES * MAX_UPLOAD_FILE_BYTES + ENVELOPE_ALLOWANCE;
export const MAX_AUDIO_BODY_BYTES = MAX_AUDIO_BYTES + ENVELOPE_ALLOWANCE;

type MultipartResult = { ok: true; form: FormData } | { ok: false; status: 400 | 413 };

function cancelBody(body: ReadableStream<Uint8Array> | null): void {
  // Admission must not wait for an uncooperative sender to finish cancellation.
  if (body) void body.cancel().catch(() => {});
}

/**
 * Bound bytes admitted to the platform's multipart parser, not its peak memory. A length header
 * can refuse an oversized request early, but cannot authorize a stream that exceeds the cap.
 */
export async function readBoundedMultipart(request: Pick<Request, "headers" | "body">, maxBytes: number): Promise<MultipartResult> {
  const declared = request.headers.get("content-length");
  const length = declared === null ? null : Number(declared);
  if (declared !== null && !/^\d+$/.test(declared)) {
    cancelBody(request.body);
    return { ok: false, status: 400 };
  }
  if (length !== null && length > maxBytes) {
    cancelBody(request.body);
    return { ok: false, status: 413 };
  }
  const type = request.headers.get("content-type");
  if (!type || !/^multipart\/form-data(?:;|$)/i.test(type) || !request.body) {
    cancelBody(request.body);
    return { ok: false, status: 400 };
  }

  let received = 0, rejected: 400 | 413 = 400;
  let limited: ReadableStream<Uint8Array> | undefined;
  try {
    limited = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (chunk.byteLength > maxBytes - received) {
          rejected = 413;
          throw new Error("Multipart size limit exceeded.");
        }
        received += chunk.byteLength;
        if (length !== null && received > length) throw new Error("Invalid multipart request length.");
        controller.enqueue(chunk);
      },
      flush() {
        if (length !== null && received !== length) throw new Error("Invalid multipart request length.");
      },
    }));
    const form = await new Response(limited, { headers: { "content-type": type } }).formData();
    return { ok: true, form };
  } catch {
    // Errors in the bounded transform propagate cancellation upstream. If the multipart parser
    // refused before reading, also try to cancel its input (a consumed/locked stream is harmless).
    if (limited) cancelBody(limited);
    else cancelBody(request.body);
    return { ok: false, status: rejected };
  }
}
