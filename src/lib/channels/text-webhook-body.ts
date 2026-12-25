import { readSignedBody } from "./signed-body.ts";

type TextWebhookBody =
  | { ok: true; reader: Response }
  | { ok: false; status: 400 | 413 };

/**
 * Token-authenticated text endpoints share the signed webhook's bounded byte admission. A
 * Response body reader exposes the same JSON/FormData parsers as Request, preserving the
 * original media type and form boundary without parsing or retaining an unbounded request.
 */
export async function readTextWebhookBody(request: Request, maxBytes?: number): Promise<TextWebhookBody> {
  const type = request.headers.get("content-type");
  const headers = type ? { "content-type": type } : undefined;
  const declared = request.headers.get("content-length");
  // Preserve the old parsers' empty-body behavior (in particular, an empty inbox is ignored).
  if (request.body === null && (declared === null || /^0+$/.test(declared))) {
    return { ok: true, reader: new Response(null, { headers }) };
  }
  const admitted = await readSignedBody(request, maxBytes);
  if (!admitted.ok) return admitted;
  return { ok: true, reader: new Response(admitted.bytes, { headers }) };
}
