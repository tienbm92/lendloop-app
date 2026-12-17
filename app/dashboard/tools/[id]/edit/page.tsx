"use client";

import { useQuery } from "convex/react";
import { useParams } from "next/navigation";
import { ToolForm } from "@/components/ToolForm";
import { EmptyState, Loading } from "@/components/ui";
import { api } from "@/convex/_generated/api";

export default function EditToolPage() {
  const params = useParams<{ id: string }>();
  const tools = useQuery(api.tools.mine, {});
  const tool = tools?.find((candidate) => candidate._id === params.id);

  return (
    <div>
      <h2 className="page-title">Edit listing</h2>
      {tools === undefined ? (
        <Loading label="Loading listing…" />
      ) : tool === undefined ? (
        <EmptyState>
          This listing is not yours (or no longer exists), so there is nothing
          to edit here.
        </EmptyState>
      ) : (
        <ToolForm
          mode="edit"
          toolId={tool._id}
          initial={{
            name: tool.name,
            category: tool.category,
            condition: tool.condition,
            description: tool.description,
          }}
        />
      )}
    </div>
  );
}
