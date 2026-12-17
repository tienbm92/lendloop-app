import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  query,
} from "./_generated/server";
import { findUserByClerkId, requireIdentity } from "./lib/auth";
import { isValidDateString } from "./lib/dates";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signRequest } from "./lib/hmac";

/**
 * Bridge to the n8n automations.
 *
 * Outbound (`dispatchLoanEvent`): after every loan mutation, Convex POSTs a
 * signed webhook to n8n. Bounded retries; the outcome is always stored in
 * `automationEvents`, so a failed delivery is visible, never silent.
 *
 * Inbound (`recordReminder`, `recordDeliveryFailure`): idempotent upserts
 * keyed by `${loanId}:${kind}:${dayKey}` so n8n retries cannot create
 * duplicate rows.
 *
 * Note on action capabilities: Convex actions cannot touch `ctx.db` directly,
 * so reads go through internal queries (`ctx.run.query`) and writes through
 * internal mutations (`ctx.run.mutation`). Loan mutations pass the fully
 * built payload as scheduled-function arguments.
 */

const MAX_DISPATCH_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = [500, 2000] as const;

/** Current stored status for an idempotency key (or null). */
export const eventStatus = internalQuery({
  args: { idempotencyKey: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_idempotency_key", (q) => q.eq("idempotencyKey", args.idempotencyKey))
      .unique();
    return existing?.status ?? null;
  },
});

/**
 * Approved loans whose return date has passed, with notifier-safe fields.
 * Loans that already have a *delivered* reminder for `asOf` are excluded, so
 * re-running the daily workflow (manual retry, n8n restart) cannot notify the
 * same borrower twice for the same day. Failed reminders stay in the list —
 * the next run gets another chance to deliver.
 */
export const overdueLoans = internalQuery({
  args: { asOf: v.string() },
  handler: async (ctx, args) => {
    const approved = await ctx.db
      .query("loans")
      .withIndex("by_status", (q) => q.eq("status", "approved"))
      .collect();
    const rows: Array<{
      loanId: Id<"loans">;
      toolName: string;
      endDate: string;
      requesterClerkId: string;
      ownerClerkId: string;
    }> = [];
    for (const loan of approved) {
      if (loan.endDate >= args.asOf) {
        continue;
      }
      const reminderKey = `${loan._id}:overdue_reminder:${args.asOf}`;
      const reminder = await ctx.db
        .query("automationEvents")
        .withIndex("by_idempotency_key", (q) => q.eq("idempotencyKey", reminderKey))
        .unique();
      if (reminder !== null && reminder.status === "delivered") {
        continue;
      }
      const tool = await ctx.db.get(loan.toolId);
      const requester = await ctx.db.get(loan.requesterId);
      const owner = await ctx.db.get(loan.ownerId);
      rows.push({
        loanId: loan._id,
        toolName: tool?.name ?? "a removed listing",
        endDate: loan.endDate,
        requesterClerkId: requester?.clerkId ?? "",
        ownerClerkId: owner?.clerkId ?? "",
      });
    }
    return rows;
  },
});

/** Insert-or-update one automation event by its idempotency key. */
export const upsertEvent = internalMutation({
  args: {
    loanId: v.id("loans"),
    kind: v.string(),
    status: v.union(v.literal("delivered"), v.literal("failed"), v.literal("skipped")),
    idempotencyKey: v.string(),
    detail: v.string(),
    attempts: v.number(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_idempotency_key", (q) => q.eq("idempotencyKey", args.idempotencyKey))
      .unique();
    if (existing !== null) {
      await ctx.db.patch(existing._id, {
        status: args.status,
        detail: args.detail,
        attempts: args.attempts,
        updatedAt: Date.now(),
      });
      return existing._id;
    }
    return await ctx.db.insert("automationEvents", {
      loanId: args.loanId,
      kind: args.kind,
      status: args.status,
      idempotencyKey: args.idempotencyKey,
      detail: args.detail,
      attempts: args.attempts,
      updatedAt: Date.now(),
    });
  },
});

export interface LoanEventArgs {
  loanId: Id<"loans">;
  kind: string;
  toolName: string;
  loanStatus: string;
  startDate: string;
  endDate: string;
  requesterClerkId: string;
  ownerClerkId: string;
}

/**
 * POSTs one loan event to the n8n webhook with HMAC-SHA256 over the raw body
 * plus a timestamp header (anti-replay). The payload carries only what a
 * notifier needs — no descriptions, no emails, no internal ids.
 */
export const dispatchLoanEvent = internalAction({
  args: {
    loanId: v.id("loans"),
    kind: v.string(),
    toolName: v.string(),
    loanStatus: v.string(),
    startDate: v.string(),
    endDate: v.string(),
    requesterClerkId: v.string(),
    ownerClerkId: v.string(),
  },
  handler: async (ctx, args) => {
    const idempotencyKey = `${args.loanId}:${args.kind}`;
    const stored = await ctx.runQuery(internal.automation.eventStatus, { idempotencyKey });
    if (stored === "delivered") {
      return { status: "already_delivered" as const };
    }

    const url = process.env.N8N_LOAN_WEBHOOK_URL ?? "";
    const secret = process.env.N8N_SHARED_SECRET ?? "";
    if (url === "" || secret === "") {
      await ctx.runMutation(internal.automation.upsertEvent, {
        loanId: args.loanId,
        kind: args.kind,
        status: "skipped",
        idempotencyKey,
        detail: "n8n webhook not configured (N8N_LOAN_WEBHOOK_URL / N8N_SHARED_SECRET)",
        attempts: 0,
      });
      return { status: "skipped" as const };
    }

    const body = JSON.stringify({
      event: args.kind,
      loanId: args.loanId,
      toolName: args.toolName,
      loanStatus: args.loanStatus,
      startDate: args.startDate,
      endDate: args.endDate,
      requesterClerkId: args.requesterClerkId,
      ownerClerkId: args.ownerClerkId,
    });

    let lastError = "unknown error";
    for (let attempt = 1; attempt <= MAX_DISPATCH_ATTEMPTS; attempt += 1) {
      try {
        const timestamp = String(Date.now());
        const signature = await signRequest(secret, timestamp, body);
        const response = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [TIMESTAMP_HEADER]: timestamp,
            [SIGNATURE_HEADER]: signature,
          },
          body,
        });
        if (response.ok) {
          await ctx.runMutation(internal.automation.upsertEvent, {
            loanId: args.loanId,
            kind: args.kind,
            status: "delivered",
            idempotencyKey,
            detail: `n8n accepted the event (HTTP ${response.status})`,
            attempts: attempt,
          });
          return { status: "delivered" as const };
        }
        lastError = `HTTP ${response.status}`;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      if (attempt < MAX_DISPATCH_ATTEMPTS) {
        await new Promise((resolve) =>
          setTimeout(resolve, RETRY_BACKOFF_MS[attempt - 1] ?? 2000),
        );
      }
    }
    await ctx.runMutation(internal.automation.upsertEvent, {
      loanId: args.loanId,
      kind: args.kind,
      status: "failed",
      idempotencyKey,
      detail: `n8n delivery failed after ${MAX_DISPATCH_ATTEMPTS} attempts: ${lastError}`,
      attempts: MAX_DISPATCH_ATTEMPTS,
    });
    return { status: "failed" as const };
  },
});

/**
 * Inbound write-back for the daily overdue-reminder workflow.
 * Idempotency key = loan + reminder date, so a retried n8n run updates the
 * same row instead of adding a second reminder record.
 */
export const recordReminder = internalMutation({
  args: {
    loanId: v.id("loans"),
    reminderDate: v.string(),
    delivered: v.boolean(),
    detail: v.string(),
  },
  handler: async (ctx, args) => {
    if (!isValidDateString(args.reminderDate)) {
      throw new Error("reminderDate must be a real calendar date (YYYY-MM-DD).");
    }
    const loan = await ctx.db.get(args.loanId);
    if (loan === null) {
      return { ok: false, reason: "unknown_loan" as const };
    }
    if (loan.status !== "approved") {
      return { ok: false, reason: "not_active" as const };
    }
    const idempotencyKey = `${loan._id}:overdue_reminder:${args.reminderDate}`;
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_idempotency_key", (q) => q.eq("idempotencyKey", idempotencyKey))
      .unique();
    if (existing !== null) {
      // A retry may turn a failed attempt into a delivered one. Never the other
      // way round: a late failure report must not re-open a sent reminder.
      if (existing.status !== "delivered" && args.delivered) {
        await ctx.db.patch(existing._id, {
          status: "delivered",
          detail: args.detail,
          attempts: existing.attempts + 1,
          updatedAt: Date.now(),
        });
        return { ok: true, status: "recorded" as const };
      }
      return { ok: true, status: "already_recorded" as const };
    }
    await ctx.db.insert("automationEvents", {
      loanId: loan._id,
      kind: "overdue_reminder",
      status: args.delivered ? "delivered" : "failed",
      idempotencyKey,
      detail: args.detail,
      attempts: 1,
      updatedAt: Date.now(),
    });
    return { ok: true, status: "recorded" as const };
  },
});

/**
 * Inbound write-back for the n8n error workflow: a failed step is recorded as
 * a `delivery_error` event so it surfaces in the loan activity instead of
 * vanishing. One row per loan + source + day; repeats bump its counter.
 */
export const recordDeliveryFailure = internalMutation({
  args: {
    loanId: v.id("loans"),
    sourceKind: v.string(),
    dateKey: v.string(),
    detail: v.string(),
  },
  handler: async (ctx, args) => {
    if (!isValidDateString(args.dateKey)) {
      throw new Error("dateKey must be a real calendar date (YYYY-MM-DD).");
    }
    const loan = await ctx.db.get(args.loanId);
    if (loan === null) {
      return { ok: false, reason: "unknown_loan" as const };
    }
    const idempotencyKey = `${loan._id}:delivery_error:${args.sourceKind}:${args.dateKey}`;
    const detail = `n8n reported a failure for "${args.sourceKind}": ${args.detail}`.slice(0, 400);
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_idempotency_key", (q) => q.eq("idempotencyKey", idempotencyKey))
      .unique();
    if (existing !== null) {
      await ctx.db.patch(existing._id, {
        detail,
        attempts: existing.attempts + 1,
        updatedAt: Date.now(),
      });
    } else {
      await ctx.db.insert("automationEvents", {
        loanId: loan._id,
        kind: "delivery_error",
        status: "failed",
        idempotencyKey,
        detail,
        attempts: 1,
        updatedAt: Date.now(),
      });
    }
    return { ok: true, status: "recorded" as const };
  },
});

/**
 * Recent automation activity for one loan (the "Reminder sent 2 days ago"
 * line). Only loan participants and admins may read it.
 */
export const recentEvents = query({
  args: { loanId: v.id("loans") },
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx);
    const user = await findUserByClerkId(ctx, identity.subject);
    if (user === null) {
      // No profile row yet → the caller cannot be a loan participant.
      return [];
    }
    const loan = await ctx.db.get(args.loanId);
    if (loan === null) {
      return [];
    }
    const isParticipant =
      loan.requesterId === user._id || loan.ownerId === user._id || user.role === "admin";
    if (!isParticipant) {
      return [];
    }
    const events = await ctx.db
      .query("automationEvents")
      .withIndex("by_loan", (q) => q.eq("loanId", args.loanId))
      .collect();
    return [...events]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 5)
      .map((event) => ({
        kind: event.kind,
        status: event.status,
        detail: event.detail,
        updatedAt: event.updatedAt,
      }));
  },
});
