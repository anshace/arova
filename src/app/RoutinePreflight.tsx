"use client";

import { routinePreflight, type RoutineSetup } from "@/lib/routine-preflight";

/** A review aid; saving a schedule must not depend on current provider availability. */
export function RoutinePreflight({ compact = false, ...setup }: RoutineSetup & { compact?: boolean }) {
  const checks = routinePreflight(setup);
  const blocked = checks.filter(c => c.level === "blocked").length;
  const warnings = checks.filter(c => c.level === "warning").length;
  const title = `Text response only · setup check${blocked ? ` · ${blocked} current blocker${blocked === 1 ? "" : "s"}` : ""}${warnings ? " · caution" : ""}`;
  const body = <div className="hint">
    {checks.map(c => <div key={c.text}>{c.level === "blocked" ? "Blocked now: " : c.level === "warning" ? "Caution: " : ""}{c.text}</div>)}
    <div>Saving does not test or run the routine. These checks reflect the last-loaded setup.</div>
  </div>;
  return compact ? <details className="hint"><summary>{title}</summary>{body}</details>
    : <div className="hint"><strong>{title}</strong>{body}</div>;
}
