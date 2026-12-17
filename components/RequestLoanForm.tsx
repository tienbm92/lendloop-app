"use client";

import { useState, type FormEvent } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { api } from "@/convex/_generated/api";
import { useCall } from "@/lib/useCall";

/** Borrow request with a date window. Rules are enforced server-side. */
export function RequestLoanForm({ toolId }: { toolId: Id<"tools"> }) {
  const { call, busyKey, error } = useCall(api.loans.request);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [sent, setSent] = useState(false);
  const today = new Date().toISOString().slice(0, 10);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await call({ toolId, startDate, endDate }, toolId);
    if (ok) {
      setSent(true);
    }
  }

  if (sent) {
    return <p className="activity">Request sent — waiting for the owner.</p>;
  }

  return (
    <form className="row" onSubmit={submit}>
      <label className="sr-only" htmlFor={`start-${toolId}`}>
        From
      </label>
      <input
        id={`start-${toolId}`}
        type="date"
        min={today}
        value={startDate}
        onChange={(event) => setStartDate(event.target.value)}
        required
        style={{ width: "auto" }}
      />
      <label className="sr-only" htmlFor={`end-${toolId}`}>
        Until
      </label>
      <input
        id={`end-${toolId}`}
        type="date"
        min={startDate || today}
        value={endDate}
        onChange={(event) => setEndDate(event.target.value)}
        required
        style={{ width: "auto" }}
      />
      <button type="submit" disabled={busyKey === toolId}>
        {busyKey === toolId ? "Sending…" : "Request"}
      </button>
      {error !== null && <span className="activity">{error}</span>}
    </form>
  );
}
