import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import { findUserByClerkId, requireIdentity, requireUser } from "./lib/auth";
import { isValidDateString, rangesOverlap, todayUtc } from "./lib/dates";
import type { LoanEventArgs } from "./automation";

/**
 * Loan lifecycle (the whole business of LendLoop):
 *
 *   pending ──approve──▶ approved ──markReturned──▶ returned
 *      └────decline────▶ declined
 *
 * Every transition and every ownership check happens here, server-side.
 * Each transition schedules a fire-and-forget dispatch to n8n (see
 * `automation.ts`); the scheduled call passes the ready-made payload because
 * actions cannot read the database directly.
 */

async function hasOverlappingApproved(
  ctx: Pick<MutationCtx, "db">,
  toolId: Doc<"tools">["_id"],
  startDate: string,
  endDate: string,
  exceptLoanId?: Doc<"loans">["_id"],
): Promise<boolean> {
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
    .collect();
  return approved.some(
    (loan) =>
      loan._id !== exceptLoanId &&
      rangesOverlap(startDate, endDate, loan.startDate, loan.endDate),
  );
}

async function scheduleLoanEvent(
  ctx: MutationCtx,
  args: LoanEventArgs,
): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.automation.dispatchLoanEvent, args);
}

/** Member asks to borrow someone else's tool for a date window. */
export const request = mutation({
  args: { toolId: v.id("tools"), startDate: v.string(), endDate: v.string() },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const tool = await ctx.db.get(args.toolId);
    if (tool === null) {
      throw new Error("Listing not found.");
    }
    if (tool.ownerId === user._id) {
      throw new Error("You cannot borrow your own tool.");
    }
    if (!isValidDateString(args.startDate) || !isValidDateString(args.endDate)) {
      throw new Error("Use real calendar dates (YYYY-MM-DD).");
    }
    const today = todayUtc(Date.now());
    if (args.startDate < today) {
      throw new Error("Pick-up date cannot be in the past.");
    }
    if (args.endDate < args.startDate) {
      throw new Error("Return date cannot be before pick-up date.");
    }
    if (await hasOverlappingApproved(ctx, tool._id, args.startDate, args.endDate)) {
      throw new Error("Those dates overlap an existing loan.");
    }
    const owner = await ctx.db.get(tool.ownerId);
    const loanId = await ctx.db.insert("loans", {
      toolId: tool._id,
      requesterId: user._id,
      ownerId: tool.ownerId,
      startDate: args.startDate,
      endDate: args.endDate,
      status: "pending",
      createdAt: Date.now(),
    });
    await scheduleLoanEvent(ctx, {
      loanId,
      kind: "loan_requested",
      toolName: tool.name,
      loanStatus: "pending",
      startDate: args.startDate,
      endDate: args.endDate,
      requesterClerkId: user.clerkId,
      ownerClerkId: owner?.clerkId ?? "",
    });
    return loanId;
  },
});

/** Tool owner accepts a pending request. */
export const approve = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const loan = await ctx.db.get(args.loanId);
    if (loan === null) {
      throw new Error("Request not found.");
    }
    if (loan.ownerId !== user._id) {
      throw new Error("Only the tool's owner can respond to this request.");
    }
    if (loan.status !== "pending") {
      throw new Error("Only pending requests can be approved.");
    }
    const today = todayUtc(Date.now());
    if (loan.endDate < today) {
      throw new Error("The requested period has already passed.");
    }
    if (
      await hasOverlappingApproved(ctx, loan.toolId, loan.startDate, loan.endDate, loan._id)
    ) {
      throw new Error("Another loan already covers those dates.");
    }
    const tool = await ctx.db.get(loan.toolId);
    const requester = await ctx.db.get(loan.requesterId);
    await ctx.db.patch(loan._id, { status: "approved", respondedAt: Date.now() });
    await ctx.db.patch(loan.toolId, { status: "borrowed" });
    await scheduleLoanEvent(ctx, {
      loanId: loan._id,
      kind: "loan_approved",
      toolName: tool?.name ?? "a removed listing",
      loanStatus: "approved",
      startDate: loan.startDate,
      endDate: loan.endDate,
      requesterClerkId: requester?.clerkId ?? "",
      ownerClerkId: user.clerkId,
    });
  },
});

/** Tool owner rejects a pending request. */
export const decline = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const loan = await ctx.db.get(args.loanId);
    if (loan === null) {
      throw new Error("Request not found.");
    }
    if (loan.ownerId !== user._id) {
      throw new Error("Only the tool's owner can respond to this request.");
    }
    if (loan.status !== "pending") {
      throw new Error("Only pending requests can be declined.");
    }
    const tool = await ctx.db.get(loan.toolId);
    const requester = await ctx.db.get(loan.requesterId);
    await ctx.db.patch(loan._id, { status: "declined", respondedAt: Date.now() });
    await scheduleLoanEvent(ctx, {
      loanId: loan._id,
      kind: "loan_declined",
      toolName: tool?.name ?? "a removed listing",
      loanStatus: "declined",
      startDate: loan.startDate,
      endDate: loan.endDate,
      requesterClerkId: requester?.clerkId ?? "",
      ownerClerkId: user.clerkId,
    });
  },
});

/** Tool owner confirms the tool came back (admins too, as moderators). */
export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const loan = await ctx.db.get(args.loanId);
    if (loan === null) {
      throw new Error("Request not found.");
    }
    if (loan.ownerId !== user._id && user.role !== "admin") {
      throw new Error("Only the tool's owner can mark it returned.");
    }
    if (loan.status !== "approved") {
      throw new Error("Only approved loans can be marked returned.");
    }
    const tool = await ctx.db.get(loan.toolId);
    const requester = await ctx.db.get(loan.requesterId);
    await ctx.db.patch(loan._id, { status: "returned", respondedAt: Date.now() });
    // Recompute the tool's availability from the database instead of assuming
    // this was the only active loan: the overlap rule only blocks *overlapping*
    // windows, so a second approved loan in a later window can still hold it.
    const stillOut = await ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) =>
        q.eq("toolId", loan.toolId).eq("status", "approved"),
      )
      .first();
    await ctx.db.patch(loan.toolId, {
      status: stillOut === null ? "available" : "borrowed",
    });
    await scheduleLoanEvent(ctx, {
      loanId: loan._id,
      kind: "loan_returned",
      toolName: tool?.name ?? "a removed listing",
      loanStatus: "returned",
      startDate: loan.startDate,
      endDate: loan.endDate,
      requesterClerkId: requester?.clerkId ?? "",
      ownerClerkId: loan.ownerId === user._id ? user.clerkId : (await ctx.db.get(loan.ownerId))?.clerkId ?? "",
    });
  },
});

type LoanView = {
  _id: Doc<"loans">["_id"];
  toolName: string;
  toolCategory: string;
  startDate: string;
  endDate: string;
  status: string;
  counterpartName: string;
  createdAt: number;
};

function toLoanView(
  loan: Doc<"loans">,
  tool: Doc<"tools"> | null,
  counterpart: Doc<"users"> | null,
): LoanView {
  return {
    _id: loan._id,
    toolName: tool?.name ?? "Removed listing",
    toolCategory: tool?.category ?? "other",
    startDate: loan.startDate,
    endDate: loan.endDate,
    status: loan.status,
    counterpartName: counterpart?.displayName ?? "Unknown member",
    createdAt: loan.createdAt,
  };
}

/**
 * Requests other members sent for MY tools (incoming). Empty — never an
 * error — while the caller's `users` row has not been provisioned yet.
 */
export const incoming = query({
  args: {},
  handler: async (ctx) => {
    const identity = await requireIdentity(ctx);
    const user = await findUserByClerkId(ctx, identity.subject);
    if (user === null) {
      return [];
    }
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_owner", (q) => q.eq("ownerId", user._id))
      .collect();
    const rows: LoanView[] = [];
    for (const loan of loans) {
      rows.push(
        toLoanView(loan, await ctx.db.get(loan.toolId), await ctx.db.get(loan.requesterId)),
      );
    }
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  },
});

/** Requests I sent (my borrows). Empty before the profile row exists. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const identity = await requireIdentity(ctx);
    const user = await findUserByClerkId(ctx, identity.subject);
    if (user === null) {
      return [];
    }
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_requester", (q) => q.eq("requesterId", user._id))
      .collect();
    const rows: LoanView[] = [];
    for (const loan of loans) {
      rows.push(
        toLoanView(loan, await ctx.db.get(loan.toolId), await ctx.db.get(loan.ownerId)),
      );
    }
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  },
});
