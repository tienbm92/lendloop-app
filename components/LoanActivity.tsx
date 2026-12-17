"use client";

import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { relativeTime } from "@/lib/time";

/**
 * One-line summary of the latest automation activity on a
 * loan, e.g. "Reminder sent 2 days ago". The server query already restricts
 * this to loan participants and admins.
 */

const BASE_LABELS: Record<string, string> = {
  loan_requested: "Request created",
  loan_approved: "Loan approved",
  loan_declined: "Request declined",
  loan_returned: "Marked returned",
  overdue_reminder: "Reminder sent",
  delivery_error: "Automation error",
};

export function LoanActivity({ loanId }: { loanId: Id<"loans"> }) {
  const events = useQuery(api.automation.recentEvents, { loanId });
  if (events === undefined || events.length === 0) {
    return null;
  }
  const latest = events[0];
  if (latest === undefined) {
    return null;
  }
  const base = BASE_LABELS[latest.kind] ?? latest.kind;
  const failed = latest.status === "failed";
  const skipped = latest.status === "skipped";
  const text = failed
    ? `${base} ${relativeTime(latest.updatedAt)} · notification not delivered`
    : skipped
      ? "Automation paused (webhook not configured)"
      : `${base} ${relativeTime(latest.updatedAt)}`;
  return <p className="activity">{text}</p>;
}
