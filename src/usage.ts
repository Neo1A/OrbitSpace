export const fmt = (n: number) => {
  const k = Math.min(
    5,
    Math.max(0, Math.floor(Math.log2(Math.abs(n) || 1) / 10)),
  );
  return (
    (n / 1024 ** k).toFixed(
      !k ? 0 : k === 1 || (k === 2 && n >= 100 * 1024 ** 2) ? 1 : 2,
    ) +
    " " +
    ["B", "KB", "MB", "GB", "TB", "PB"][k]
  );
};
export const pct = (n: number) =>
  n > 0 && n < 0.001 ? "<0.1%" : (100 * n).toFixed(1) + "%";

export const VISIBLE_ITEMS = 6;
export const sliceColor = (i: number) =>
  i >= 0 && i < VISIBLE_ITEMS
    ? "var(--seg-" + (i + 1) + ")"
    : "var(--seg-rest)";

export const allocationShare = (bytes: number, total: number) =>
  total > 0 ? Math.max(0, Math.min(1, bytes / total)) : 0;

// Keep the distinction between empty entries, tiny shares, and a true 100%.
export function shareLabel(share: number) {
  if (share <= 0) return "0%";
  if (share >= 1) return "100%";
  if (share < 0.001) return "<0.1%";
  if (share > 0.999) return ">99.9%";
  return (share * 100).toFixed(1) + "%";
}

export function usageSlices<R extends { allocated: number }>(
  rows: readonly R[],
  total: number,
) {
  let covered = 0;
  // The table may be filtered, sorted or paged. Its visible rows are never
  // the denominator. Subtract integer bytes before computing proportions.
  const parts = (total > 0 ? rows.slice(0, VISIBLE_ITEMS) : []).map((row) => {
    const offset = allocationShare(covered, total);
    covered += row.allocated;
    return { row, offset, share: allocationShare(row.allocated, total) };
  });
  const largest = parts.reduce(
    (index, part, i) =>
      part.row.allocated > parts[index].row.allocated ? i : index,
    0,
  );
  return { parts, largest, remainder: Math.max(0, total - covered) };
}
