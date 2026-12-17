"use client";

import { useQuery } from "convex/react";
import Link from "next/link";
import { useState } from "react";
import { RequestLoanForm } from "@/components/RequestLoanForm";
import { EmptyState, Loading, StatusBadge } from "@/components/ui";
import { api } from "@/convex/_generated/api";
import { categoryOptions, categoryLabel, conditionLabel } from "@/lib/labels";

/** All tools, with category filter and borrow requests. */
export default function BoardPage() {
  const [category, setCategory] = useState("");
  const tools = useQuery(
    api.tools.browse,
    category === "" ? {} : { category },
  );

  return (
    <div>
      <div className="spread">
        <h2 className="page-title">Community tools</h2>
        <Link href="/dashboard/tools/new" className="btn">
          List a tool
        </Link>
      </div>

      <div className="row" style={{ marginBottom: 16 }}>
        <label htmlFor="category-filter" style={{ marginBottom: 0 }}>
          Category
        </label>
        <select
          id="category-filter"
          value={category}
          onChange={(event) => setCategory(event.target.value)}
          style={{ width: "auto" }}
        >
          <option value="">All categories</option>
          {categoryOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      {tools === undefined ? (
        <Loading label="Loading tools…" />
      ) : tools.length === 0 ? (
        <EmptyState>
          No tools match this filter. List one, or try another category.
        </EmptyState>
      ) : (
        tools.map((tool) => (
          <article className="card" key={tool._id}>
            <div className="spread">
              <div>
                <h3>
                  {tool.name} <StatusBadge status={tool.status} />
                  {tool.trustedLender && (
                    <span className="badge trusted">Trusted lender</span>
                  )}
                </h3>
                <p className="meta">
                  {categoryLabel(tool.category)} · {conditionLabel(tool.condition)} ·{" "}
                  {tool.isMine ? "your listing" : `from ${tool.ownerName}`}
                </p>
                {tool.description !== "" && (
                  <p className="desc">{tool.description}</p>
                )}
              </div>
              <div>
                {tool.isMine ? null : tool.status === "available" ? (
                  <RequestLoanForm toolId={tool._id} />
                ) : (
                  <span className="badge borrowed">On loan</span>
                )}
              </div>
            </div>
          </article>
        ))
      )}
    </div>
  );
}
