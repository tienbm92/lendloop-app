"use client";

import { useQuery } from "convex/react";
import { LoanActivity } from "@/components/LoanActivity";
import { EmptyState, ErrorBanner, Loading, StatusBadge } from "@/components/ui";
import { api } from "@/convex/_generated/api";
import { useCall } from "@/lib/useCall";

/** Requests from neighbors for my tools: approve/decline, mark returned. */
export default function IncomingPage() {
  const loans = useQuery(api.loans.incoming, {});
  const { call: approve, busyKey: approveBusy, error: approveError } =
    useCall(api.loans.approve);
  const { call: decline, busyKey: declineBusy, error: declineError } =
    useCall(api.loans.decline);
  const { call: markReturned, busyKey: returnedBusy, error: returnedError } =
    useCall(api.loans.markReturned);

  const error = approveError ?? declineError ?? returnedError;
  const busy = (loanId: string) =>
    approveBusy === loanId || declineBusy === loanId || returnedBusy === loanId;
  const pending = loans?.filter((loan) => loan.status === "pending") ?? [];
  const active = loans?.filter((loan) => loan.status === "approved") ?? [];
  const closed = loans?.filter((loan) => loan.status === "declined" || loan.status === "returned") ?? [];

  return (
    <div>
      <h2 className="page-title">Incoming requests</h2>
      {error !== null && <ErrorBanner message={error} />}
      {loans === undefined ? (
        <Loading label="Loading requests…" />
      ) : loans.length === 0 ? (
        <EmptyState>No one has asked to borrow your tools yet.</EmptyState>
      ) : (
        <>
          {pending.map((loan) => (
            <article className="card" key={loan._id}>
              <div className="spread">
                <div>
                  <h3>
                    {loan.toolName} <StatusBadge status={loan.status} />
                  </h3>
                  <p className="meta">
                    {loan.counterpartName} · {loan.startDate} → {loan.endDate}
                  </p>
                  <LoanActivity loanId={loan._id} />
                </div>
                <div className="row">
                  <button
                    type="button"
                    disabled={busy(loan._id)}
                    onClick={() => void approve({ loanId: loan._id }, loan._id)}
                  >
                    {approveBusy === loan._id ? "…" : "Approve"}
                  </button>
                  <button
                    type="button"
                    className="danger"
                    disabled={busy(loan._id)}
                    onClick={() => void decline({ loanId: loan._id }, loan._id)}
                  >
                    {declineBusy === loan._id ? "…" : "Decline"}
                  </button>
                </div>
              </div>
            </article>
          ))}
          {active.map((loan) => (
            <article className="card" key={loan._id}>
              <div className="spread">
                <div>
                  <h3>
                    {loan.toolName} <StatusBadge status={loan.status} />
                  </h3>
                  <p className="meta">
                    With {loan.counterpartName} · due {loan.endDate}
                  </p>
                  <LoanActivity loanId={loan._id} />
                </div>
                <button
                  type="button"
                  disabled={busy(loan._id)}
                  onClick={() =>
                    void markReturned({ loanId: loan._id }, loan._id)
                  }
                >
                  {returnedBusy === loan._id ? "…" : "Mark returned"}
                </button>
              </div>
            </article>
          ))}
          {closed.length > 0 && (
            <div className="table-wrap card">
              <table>
                <thead>
                  <tr>
                    <th>Tool</th>
                    <th>Requester</th>
                    <th>Dates</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {closed.map((loan) => (
                    <tr key={loan._id}>
                      <td>{loan.toolName}</td>
                      <td>{loan.counterpartName}</td>
                      <td>
                        {loan.startDate} → {loan.endDate}
                      </td>
                      <td>
                        <StatusBadge status={loan.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
