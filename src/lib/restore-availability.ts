/**
 * Authenticated restore is intentionally unavailable until destination ownership, atomic data
 * restore, dormant automation and explicit workspace selection are verified together.
 * This is not a feature flag. Do not add an environment or request override.
 */
export function authenticatedRestoreAvailability(): { available: boolean; reason: string } {
  return {
    available: false,
    reason: "Workspace restore is temporarily unavailable until authenticated workspace selection is supported. No data is restored or changed. JSON exports remain available.",
  };
}
