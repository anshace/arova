/**
 * Durable queue consumer startup configuration. These bounds keep polling/timers, DB leases,
 * consumer allocation and environment retention cutoffs practical and finite. Explicit bad
 * input is a startup refusal, never an implicit clamp or a deletion policy.
 */
const RULES = {
  WORKER_CONCURRENCY: { min: 1, max: 32, fallback: 1 },
  WORKER_POLL_MS: { min: 500, max: 600_000, fallback: 5_000 },
  WORKER_LEASE_MS: { min: 10_000, max: 3_600_000, fallback: 300_000 },
  RETENTION_EVENTS_DAYS: { min: 0, max: 3_650, fallback: 0 },
  RETENTION_USAGE_DAYS: { min: 0, max: 3_650, fallback: 0 },
  RETENTION_SWEEP_MS: { min: 60_000, max: 604_800_000, fallback: 3_600_000 },
} as const;

export type QueueWorkerSetting = keyof typeof RULES;
export type QueueWorkerConfig = {
  concurrency: number;
  pollMs: number;
  leaseMs: number;
  retentionEventsDays: number;
  retentionUsageDays: number;
  retentionSweepMs: number;
};

export class QueueWorkerConfigError extends Error {
  readonly setting: QueueWorkerSetting;

  constructor(setting: QueueWorkerSetting) {
    const { min, max, fallback } = RULES[setting];
    // Don't echo a supplied environment value; it could contain sensitive or invalid text.
    super(`${setting} must be a whole number from ${min} to ${max}; unset or blank uses ${fallback}.`);
    this.setting = setting;
    this.name = "QueueWorkerConfigError";
  }
}

function whole(setting: QueueWorkerSetting, env: Readonly<Record<string, string | undefined>>): number {
  const rule = RULES[setting];
  const raw = env[setting];
  if (raw === undefined || raw.trim() === "") return rule.fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < rule.min || n > rule.max) throw new QueueWorkerConfigError(setting);
  return n;
}

/** Read once, before starting the heartbeat, claim loop or any irreversible retention sweep. */
export function readQueueWorkerConfig(env: Readonly<Record<string, string | undefined>> = process.env): QueueWorkerConfig {
  return {
    concurrency: whole("WORKER_CONCURRENCY", env),
    pollMs: whole("WORKER_POLL_MS", env),
    leaseMs: whole("WORKER_LEASE_MS", env),
    retentionEventsDays: whole("RETENTION_EVENTS_DAYS", env),
    retentionUsageDays: whole("RETENTION_USAGE_DAYS", env),
    retentionSweepMs: whole("RETENTION_SWEEP_MS", env),
  };
}
