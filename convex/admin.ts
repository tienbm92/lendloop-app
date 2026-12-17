import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { findUserByClerkId } from "./lib/auth";

/**
 * Admin powers: remove any listing, see every loan, flag Trusted Lenders.
 * The role always comes from the `users` row looked up by the verified
 * Clerk subject — never from client input.
 */

/**
 * Grant (or revoke) admin. Internal only: callable from the Convex dashboard
 * / `npx convex run` (which act as the deployment owner), never from a client.
 * See README "Granting the first admin".
 */
export const grantAdmin = internalMutation({
  args: { clerkId: v.string(), admin: v.boolean() },
  handler: async (ctx, args) => {
    const existing = await findUserByClerkId(ctx, args.clerkId);
    if (existing === null) {
      // The person has not signed in yet; create the row so the grant works
      // the moment they do.
      await ctx.db.insert("users", {
        clerkId: args.clerkId,
        displayName: "Admin",
        role: args.admin ? "admin" : "user",
        trustedLender: false,
      });
      return { created: true };
    }
    await ctx.db.patch(existing._id, { role: args.admin ? "admin" : "user" });
    return { created: false };
  },
});

async function requireAdmin(ctx: MutationCtx | QueryCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (identity === null) {
    throw new Error("You must be signed in.");
  }
  const user = await findUserByClerkId(ctx, identity.subject);
  if (user === null || user.role !== "admin") {
    throw new Error("Only admins can do this.");
  }
  return user;
}

/** Admin marks a member as a Trusted Lender (badge shown next to listings). */
export const setTrustedLender = mutation({
  args: { userId: v.id("users"), trusted: v.boolean() },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const target = await ctx.db.get(args.userId);
    if (target === null) {
      throw new Error("Member not found.");
    }
    await ctx.db.patch(target._id, { trustedLender: args.trusted });
  },
});

/**
 * Admin removes any listing, including ones currently on loan. Loans of the
 * removed tool are deleted (their tool no longer exists to act on); the
 * automation event log is kept for auditability.
 */
export const forceRemoveListing = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const tool = await ctx.db.get(args.toolId);
    if (tool === null) {
      throw new Error("Listing not found.");
    }
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_tool", (q) => q.eq("toolId", tool._id))
      .collect();
    for (const loan of loans) {
      await ctx.db.delete(loan._id);
    }
    await ctx.db.delete(tool._id);
  },
});

/** Every loan in the community, for admin oversight. */
export const listAllLoans = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const loans = await ctx.db.query("loans").order("desc").collect();
    const rows = [];
    for (const loan of loans) {
      const tool = await ctx.db.get(loan.toolId);
      const requester = await ctx.db.get(loan.requesterId);
      const owner = await ctx.db.get(loan.ownerId);
      rows.push({
        _id: loan._id,
        toolName: tool?.name ?? "Removed listing",
        requesterName: requester?.displayName ?? "Unknown member",
        ownerName: owner?.displayName ?? "Unknown member",
        startDate: loan.startDate,
        endDate: loan.endDate,
        status: loan.status,
        createdAt: loan.createdAt,
      });
    }
    return rows;
  },
});

/** Member list for the admin page (trusted-lender toggle targets). */
export const listMembers = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const users = await ctx.db.query("users").collect();
    return users.map((user) => ({
      _id: user._id,
      displayName: user.displayName,
      role: user.role,
      trustedLender: user.trustedLender,
    }));
  },
});
