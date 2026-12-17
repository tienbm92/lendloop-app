"use client";

import { useQuery } from "convex/react";
import { LoanActivity } from "@/components/LoanActivity";
import { EmptyState, Loading, StatusBadge } from "@/components/ui";
import { api } from "@/convex/_generated/api";

/** Requests I sent to other members. */
export default function MyRequestsPage() {
  const loans = useQuery(api.loans.mine, {});

  return (
    <div>
      <h2 className="page-title">My requests</h2>
      {loans === undefined ? (
        <Loading label="Loading your requests…" />
      ) : loans.length === 0 ? (
        <EmptyState>
          You have not asked to borrow anything yet. Find a tool on the board.
        </EmptyState>
      ) : (
        loans.map((loan) => (
          <article className="card" key={loan._id}>
            <h3>
              {loan.toolName} <StatusBadge status={loan.status} />
            </h3>
            <p className="meta">
              From {loan.counterpartName} · {loan.startDate} → {loan.endDate}
            </p>
            <LoanActivity loanId={loan._id} />
          </article>
        ))
      )}
    </div>
  );
}
