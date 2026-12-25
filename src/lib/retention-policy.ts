/**
 * Retention overrides are tri-state: null inherits the deployment default, zero keeps
 * forever, and positive whole days override. Never use truthiness to collapse these states.
 */
export const RETENTION_MAX_DAYS = 3650;
export type RetentionForm = { events: string; usage: string };
export type RetentionOverrides = { eventsDays: number | null; usageDays: number | null };

export function retentionFormValues(eventsDays: number | null | undefined, usageDays: number | null | undefined): RetentionForm {
  return {
    events: eventsDays == null ? "" : String(eventsDays),
    usage: usageDays == null ? "" : String(usageDays),
  };
}

function parseDays(raw: string): number | null | undefined {
  if (raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 && value <= RETENTION_MAX_DAYS ? value : undefined;
}

export function parseRetentionForm(form: RetentionForm): { ok: true; value: RetentionOverrides } | { ok: false; error: string } {
  const eventsDays = parseDays(form.events);
  const usageDays = parseDays(form.usage);
  if (eventsDays === undefined || usageDays === undefined) {
    return { ok: false, error: `Use whole retention days from 0 to ${RETENTION_MAX_DAYS}; blank inherits the deployment default.` };
  }
  return { ok: true, value: { eventsDays, usageDays } };
}

/** The server validates numbers at its boundary, then writes the distinction without coercion. */
export function retentionOverrideColumns(input: RetentionOverrides) {
  return { retentionEventsDays: input.eventsDays, retentionUsageDays: input.usageDays };
}

export function retentionOverrideLabel(days: number | null): string {
  return days === null ? "deployment default" : days === 0 ? "keep forever" : `${days}d`;
}
