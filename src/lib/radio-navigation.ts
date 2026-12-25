/** Roving selection for radio groups outside toolbars. Unknown keys remain native. */
export function radioNavigationIndex(key: string, current: number, count: number): number | null {
  if (!Number.isInteger(current) || !Number.isInteger(count) || count <= 0 || current < 0 || current >= count) return null;
  if (key === "ArrowRight" || key === "ArrowDown") return (current + 1) % count;
  if (key === "ArrowLeft" || key === "ArrowUp") return (current + count - 1) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}
