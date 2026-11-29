import { NextResponse } from "next/server";
import { pushPublicKey } from "@/lib/push";

export const dynamic = "force-dynamic";

/** Spec 56 — the browser asks whether this server can push at all before subscribing. */
export async function GET() {
  const publicKey = pushPublicKey();
  if (!publicKey) return NextResponse.json({ configured: false, error: "Set PUSH_VAPID_PUBLIC_KEY and PUSH_VAPID_PRIVATE_KEY on the server to enable push." }, { status: 501 });
  return NextResponse.json({ configured: true, publicKey });
}
