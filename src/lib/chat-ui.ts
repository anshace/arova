/** The read-only history action looks one row ahead so a last full page is not mistaken for more. */
export const HISTORY_PAGE_SIZE = 100;
export function earlierPage<T>(newestFirst: readonly T[]): { earlier: T[]; earlierHasMore: boolean } {
  return { earlier: newestFirst.slice(0, HISTORY_PAGE_SIZE).reverse(), earlierHasMore: newestFirst.length > HISTORY_PAGE_SIZE };
}

/** Merge successive pages without replacing the newer messages or duplicating any row. */
export function mergeEarlierMessages<T extends { id: string }>(current: readonly T[], earlier: readonly T[]): T[] {
  const seen = new Set(current.map(m => m.id));
  const unique = earlier.filter(m => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
  return [...unique, ...current];
}

/** Plain Enter sends; Shift+Enter makes a new line. Enter confirming IME composition never sends.
 * Legacy key code 229 covers keyboards where the native composition flag is already cleared. */
export function submitComposerOnEnter(event: {
  key: string;
  shiftKey: boolean;
  nativeEvent: { isComposing: boolean; keyCode: number };
  currentTarget: { form: { requestSubmit(): void } | null };
  preventDefault(): void;
}): void {
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  event.preventDefault();
  event.currentTarget.form?.requestSubmit();
}
