/** A null result leaves ordinary Tab navigation to the browser.
 * -1 means there are no focusable children, so focus the dialog itself. */
export function wrapDialogTab(activeIndex: number, count: number, backwards: boolean): number | null {
  if (count <= 0) return -1;
  if (activeIndex < 0 || activeIndex >= count) return backwards ? count - 1 : 0;
  if (backwards && activeIndex === 0) return count - 1;
  if (!backwards && activeIndex === count - 1) return 0;
  return null;
}
