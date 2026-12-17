"use client";

import { useMutation } from "convex/react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { api } from "@/convex/_generated/api";
import { categoryOptions, conditionOptions } from "@/lib/labels";
import { ErrorBanner } from "./ui";

export interface ToolFormValues {
  name: string;
  category: string;
  condition: string;
  description: string;
}

/**
 * Create/edit tool form. Client-side checks exist for fast feedback, but the
 * authoritative validation is `assertToolFields` in convex/tools.ts.
 */
export function ToolForm({
  mode,
  toolId,
  initial,
}: {
  mode: "create" | "edit";
  toolId?: Id<"tools">;
  initial?: ToolFormValues;
}) {
  const router = useRouter();
  const createTool = useMutation(api.tools.create);
  const updateTool = useMutation(api.tools.update);
  const [values, setValues] = useState<ToolFormValues>(
    initial ?? { name: "", category: "power_tools", condition: "good", description: "" },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (field: keyof ToolFormValues) => (value: string) =>
    setValues((current) => ({ ...current, [field]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (values.name.trim().length < 2) {
      setError("Tool name must be at least 2 characters.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (mode === "create") {
        await createTool(values);
      } else if (toolId !== undefined) {
        await updateTool({ toolId, ...values });
      }
      router.push("/dashboard/my-listings");
      router.refresh();
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
      setBusy(false);
    }
  }

  return (
    <form className="stack card" onSubmit={submit}>
      {error !== null && <ErrorBanner message={error} />}
      <div>
        <label htmlFor="tool-name">Tool name</label>
        <input
          id="tool-name"
          value={values.name}
          maxLength={80}
          placeholder="Cordless drill"
          onChange={(event) => set("name")(event.target.value)}
          required
        />
      </div>
      <div>
        <label htmlFor="tool-category">Category</label>
        <select
          id="tool-category"
          value={values.category}
          onChange={(event) => set("category")(event.target.value)}
        >
          {categoryOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="tool-condition">Condition</label>
        <select
          id="tool-condition"
          value={values.condition}
          onChange={(event) => set("condition")(event.target.value)}
        >
          {conditionOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="tool-description">Description</label>
        <textarea
          id="tool-description"
          value={values.description}
          maxLength={500}
          placeholder="What it does, what to bring back with it, quirks…"
          onChange={(event) => set("description")(event.target.value)}
        />
      </div>
      <button type="submit" disabled={busy}>
        {busy ? "Saving…" : mode === "create" ? "List the tool" : "Save changes"}
      </button>
    </form>
  );
}
