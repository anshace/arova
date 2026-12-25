/** Match the responsive sidepanel breakpoint in globals.css. Desktop collapse and the
 * compact drawer are intentionally independent so rotating a device doesn't change a wide preference. */
export const COMPACT_PANEL_WIDTH = 860;
const PANEL_QUERY = `(max-width: ${COMPACT_PANEL_WIDTH}px)`;
export const isCompactPanelWidth = (width: number): boolean => width <= COMPACT_PANEL_WIDTH;

export function sectionPanelVisible(compact: boolean, desktopOpen: boolean, drawerOpen: boolean): boolean {
  return compact ? drawerOpen : desktopOpen;
}

export function getCompactPanelSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  return typeof window.matchMedia === "function" ? window.matchMedia(PANEL_QUERY).matches : isCompactPanelWidth(window.innerWidth);
}

export function subscribeCompactPanel(onChange: () => void): () => void {
  if (typeof window.matchMedia === "function") {
    const query = window.matchMedia(PANEL_QUERY);
    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    }
    query.addListener(onChange);
    return () => query.removeListener(onChange);
  }
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

export const serverCompactPanelSnapshot = (): boolean => false;
