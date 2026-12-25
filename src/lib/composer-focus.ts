export type ComposerFocusState = {
  wasRunning: boolean;
  running: boolean;
  submitted: boolean;
  disabled: boolean;
  ownedFocus: boolean;
  documentFocused: boolean;
  location: "action" | "document" | "other";
};

/** Only recover a focus loss attributable to the focused action changing state.
 * Navigation, other controls and a background browser tab always win. */
export function composerFocusHandoff(state: ComposerFocusState): "action" | "composer" | null {
  if (!state.ownedFocus || !state.documentFocused || state.location === "other") return null;
  if (state.running && !state.wasRunning && state.submitted && state.location === "document") return "action";
  if (!state.running && (state.wasRunning || (state.submitted && state.disabled))) return "composer";
  return null;
}
