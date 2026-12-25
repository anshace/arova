/**
 * Routine setup checks based only on the latest workspace snapshot. This never
 * requests a model, inspects a credential or runs a tool. It is advisory: a
 * future occurrence can use a configuration that was unavailable when saved.
 */
export type RoutineSetup = {
  seat: { name: string; status: string; provider: string } | undefined;
  profiles: readonly { name: string; label: string; configured: boolean }[];
  usage: readonly { provider: string; calls: number }[];
  dailyModelCalls: number;
  scheduler: "always-on" | "on-open" | "degraded";
};

export type RoutineCheck = { level: "blocked" | "warning" | "info"; text: string };

export function routinePreflight({ seat, profiles, usage, dailyModelCalls, scheduler }: RoutineSetup): RoutineCheck[] {
  const checks: RoutineCheck[] = [];
  if (!seat) checks.push({ level: "blocked", text: "Choose an agent before the routine can run." });
  else {
    if (seat.status !== "ACTIVE") checks.push({ level: "blocked", text: "The selected agent is paused or inactive. Resume it before running." });
    // Mirror resolveForAgent using the browser-safe profiles, never server credentials.
    const profile = seat.provider === "local" ? undefined : seat.provider === "auto"
      ? profiles.find(p => p.configured) : profiles.find(p => p.name === seat.provider);
    if (!profile) checks.push({ level: "blocked", text: "No model provider is selected and configured for this agent." });
    else if (!profile.configured) checks.push({ level: "blocked", text: `${profile.label} is not configured for this agent.` });
    else {
      checks.push({ level: "info", text: `${profile.label} is configured; connectivity not tested by this check.` });
      const calls = usage.find(u => u.provider === profile.name)?.calls ?? 0;
      if (dailyModelCalls && calls >= dailyModelCalls) checks.push({ level: "blocked", text: "This provider's daily model budget is exhausted for today (UTC)." });
    }
  }
  checks.push(scheduler === "always-on"
    ? { level: "info", text: "The scheduler clock was recently active; future runs are not guaranteed." }
    : { level: "warning", text: "No recent live scheduler clock. Automatic execution depends on a worker, an outside clock, or reopening the workspace." });
  checks.push({ level: "info", text: "A routine generates a text response; it does not run web, local or MCP tools. Existing channel delivery settings are separate." });
  return checks;
}
