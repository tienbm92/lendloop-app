"use client";

import { ToolForm } from "@/components/ToolForm";

export default function NewToolPage() {
  return (
    <div>
      <h2 className="page-title">List a tool</h2>
      <ToolForm mode="create" />
    </div>
  );
}
