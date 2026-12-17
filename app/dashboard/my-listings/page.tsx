"use client";

import { useQuery } from "convex/react";
import Link from "next/link";
import { EmptyState, ErrorBanner, Loading, StatusBadge } from "@/components/ui";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { categoryLabel, conditionLabel } from "@/lib/labels";
import { useCall } from "@/lib/useCall";

/** The signed-in member's own listings: edit, remove. */
export default function MyListingsPage() {
  const tools = useQuery(api.tools.mine, {});
  const { call, busyKey, error } = useCall(api.tools.remove);

  async function removeListing(toolId: Id<"tools">) {
    if (!window.confirm("Remove this listing? Its history stays in the log.")) {
      return;
    }
    await call({ toolId }, toolId);
  }

  return (
    <div>
      <div className="spread">
        <h2 className="page-title">My listings</h2>
        <Link href="/dashboard/tools/new" className="btn">
          Add a tool
        </Link>
      </div>
      {error !== null && <ErrorBanner message={error} />}
      {tools === undefined ? (
        <Loading label="Loading your listings…" />
      ) : tools.length === 0 ? (
        <EmptyState>
          You have not listed anything yet. Share a drill, a ladder, a pasta
          maker — neighbors will see it on the board.
        </EmptyState>
      ) : (
        tools.map((tool) => (
          <article className="card" key={tool._id}>
            <div className="spread">
              <div>
                <h3>
                  {tool.name} <StatusBadge status={tool.status} />
                </h3>
                <p className="meta">
                  {categoryLabel(tool.category)} · {conditionLabel(tool.condition)}
                </p>
                {tool.description !== "" && (
                  <p className="desc">{tool.description}</p>
                )}
              </div>
              <div className="row">
                <Link
                  href={`/dashboard/tools/${tool._id}/edit`}
                  className="btn secondary"
                >
                  Edit
                </Link>
                <button
                  type="button"
                  className="danger"
                  disabled={busyKey === tool._id}
                  onClick={() => void removeListing(tool._id)}
                >
                  {busyKey === tool._id ? "Removing…" : "Remove"}
                </button>
              </div>
            </div>
          </article>
        ))
      )}
    </div>
  );
}
