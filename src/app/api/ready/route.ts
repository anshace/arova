import { checkDatabaseSchema, createReadinessProbe, readinessResponse } from "@/lib/schema-readiness";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const probe = createReadinessProbe(checkDatabaseSchema);

/** Maintain /api/health as the legacy connectivity probe; this one requires the application schema. */
export async function GET() {
  return readinessResponse(await probe());
}
