/** Browser-safe preflight of the model the lead actually selected. This does not check
 * gateway connectivity, credentials, budgets or future availability; the server remains final. */
type BriefProfile = { name: string; label: string; configured: boolean };
type BriefLead = { name: string; provider: string; status: string };

export type BriefReadiness<P> =
  | { ready: true; kind: "ready"; profile: P; reason: null }
  | { ready: false; kind: "no-lead" | "paused" | "local" | "unconfigured" | "unknown" | "no-provider"; profile: P | null; reason: string };

export function teamBriefReadiness<P extends BriefProfile>(lead: BriefLead | null | undefined, profiles: readonly P[]): BriefReadiness<P> {
  if (!lead) return { ready: false, kind: "no-lead", profile: null, reason: "Add an agent to this organisation before briefing it." };
  // Match resolveForAgent: Auto takes the first configured profile; explicit choices never
  // fall through to another vendor; only unknown choices and Local use the local fallback.
  const profile = lead.provider === "local" ? null
    : (lead.provider === "auto" ? profiles.find(p => p.configured) : profiles.find(p => p.name === lead.provider)) ?? null;
  if (lead.status !== "ACTIVE") return { ready: false, kind: "paused", profile, reason: `${lead.name} is paused. Resume the lead before sending a brief.` };
  if (lead.provider === "local" || profile?.name === "local") return { ready: false, kind: "local", profile: null, reason: `${lead.name} uses Local replies. Team briefs require a configured model; change the lead's model before sending.` };
  if (!profile && lead.provider === "auto") return { ready: false, kind: "no-provider", profile: null, reason: "No model provider is configured on the server. Configure a model provider before sending a brief." };
  if (!profile) return { ready: false, kind: "unknown", profile: null, reason: "The lead's selected provider is unavailable; the server would fall back to Local. Choose a configured model in Lead settings." };
  if (!profile.configured) return { ready: false, kind: "unconfigured", profile, reason: `${profile.label} is selected for this lead but is not configured on the server. Choose a configured model or configure this provider.` };
  return { ready: true, kind: "ready", profile, reason: null };
}
