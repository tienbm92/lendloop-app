"use client";

import { Authenticated, AuthLoading, useQuery } from "convex/react";
import { LoanActivity } from "@/components/LoanActivity";
import { EmptyState, ErrorBanner, Loading, StatusBadge } from "@/components/ui";
import { api } from "@/convex/_generated/api";
import { categoryLabel } from "@/lib/labels";
import { useCall } from "@/lib/useCall";

/**
 * Gate for the admin console: the queries below require a session, so they
 * mount only once Convex has confirmed the Clerk JWT (same first-load issue
 * as the dashboard — see dashboard/layout.tsx).
 */
export default function AdminPage() {
  return (
    <>
      <AuthLoading>
        <main>
          <Loading label="Signing you in…" />
        </main>
      </AuthLoading>
      <Authenticated>
        <AdminConsole />
      </Authenticated>
    </>
  );
}

/**
 * Admin console: moderate every listing, watch every loan, toggle the
 * Trusted Lender flag. Server functions re-check the role — this page is
 * presentation only.
 */
function AdminConsole() {
  const me = useQuery(api.users.me, {});
  const tools = useQuery(api.tools.browse, {});
  const loans = useQuery(api.admin.listAllLoans, me?.role === "admin" ? {} : "skip");
  const members = useQuery(api.admin.listMembers, me?.role === "admin" ? {} : "skip");
  const { call: forceRemove, busyKey: removeBusy, error: removeError } =
    useCall(api.admin.forceRemoveListing);
  const { call: setTrusted, busyKey: trustBusy, error: trustError } =
    useCall(api.admin.setTrustedLender);

  if (me === undefined) {
    return (
      <main>
        <Loading label="Checking your role…" />
      </main>
    );
  }
  if (me === null || me.role !== "admin") {
    return (
      <main>
        <EmptyState>Admins only.</EmptyState>
      </main>
    );
  }

  const error = removeError ?? trustError;

  return (
    <main>
      <h2 className="page-title">Admin</h2>
      {error !== null && <ErrorBanner message={error} />}

      <h3>All loans</h3>
      {loans === undefined ? (
        <Loading label="Loading loans…" />
      ) : loans.length === 0 ? (
        <EmptyState>No loans yet.</EmptyState>
      ) : (
        <div className="table-wrap card">
          <table>
            <thead>
              <tr>
                <th>Tool</th>
                <th>Borrower</th>
                <th>Lender</th>
                <th>Dates</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {loans.map((loan) => (
                <tr key={loan._id}>
                  <td>
                    {loan.toolName}
                    <LoanActivity loanId={loan._id} />
                  </td>
                  <td>{loan.requesterName}</td>
                  <td>{loan.ownerName}</td>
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

      <h3>All listings</h3>
      {tools === undefined ? (
        <Loading label="Loading listings…" />
      ) : (
        tools.map((tool) => (
          <article className="card" key={tool._id}>
            <div className="spread">
              <div>
                <h3>
                  {tool.name} <StatusBadge status={tool.status} />
                </h3>
                <p className="meta">
                  {categoryLabel(tool.category)} · {tool.ownerName}
                </p>
              </div>
              <button
                type="button"
                className="danger"
                disabled={removeBusy === tool._id}
                onClick={() => {
                  if (window.confirm(`Remove "${tool.name}" and its loans?`)) {
                    void forceRemove({ toolId: tool._id }, tool._id);
                  }
                }}
              >
                {removeBusy === tool._id ? "Removing…" : "Remove"}
              </button>
            </div>
          </article>
        ))
      )}

      <h3>Members</h3>
      {members === undefined ? (
        <Loading label="Loading members…" />
      ) : (
        <div className="table-wrap card">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Role</th>
                <th>Trusted lender</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {members.map((member) => (
                <tr key={member._id}>
                  <td>{member.displayName}</td>
                  <td>{member.role}</td>
                  <td>{member.trustedLender ? "Yes" : "No"}</td>
                  <td>
                    <button
                      type="button"
                      className="secondary"
                      disabled={trustBusy === member._id}
                      onClick={() =>
                        void setTrusted(
                          { userId: member._id, trusted: !member.trustedLender },
                          member._id,
                        )
                      }
                    >
                      {member.trustedLender ? "Unmark" : "Mark Trusted"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
