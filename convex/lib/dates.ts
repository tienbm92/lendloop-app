/**
 * Calendar-date helpers.
 *
 * Loan windows are stored as UTC ISO date strings ("YYYY-MM-DD"). Lexicographic
 * comparison of these strings equals chronological comparison, which keeps the
 * overlap logic simple and free of timezone surprises.
 */

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** True when `value` is a real calendar date in "YYYY-MM-DD" form. */
export function isValidDateString(value: string): boolean {
  if (!DATE_PATTERN.test(value)) {
    return false;
  }
  // Reject impossible dates like 2026-02-30: parse and compare round-trip.
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Today's UTC calendar date, e.g. "2026-12-17". */
export function todayUtc(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** Inclusive overlap test between two [start, end] date-string ranges. */
export function rangesOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}
