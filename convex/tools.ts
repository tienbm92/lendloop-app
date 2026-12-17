import { v } from "convex/values";
import { TOOL_CATEGORIES, TOOL_CONDITIONS } from "./schema";
import type { Doc } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { findUserByClerkId, requireIdentity, requireUser } from "./lib/auth";

const NAME_MAX = 80;
const DESCRIPTION_MAX = 500;

function assertToolFields(
  name: string,
  category: string,
  condition: string,
  description: string,
) {
  const trimmedName = name.trim();
  if (trimmedName.length < 2 || trimmedName.length > NAME_MAX) {
    throw new Error("Tool name must be 2-80 characters.");
  }
  if (!(TOOL_CATEGORIES as readonly string[]).includes(category)) {
    throw new Error("Pick a valid category.");
  }
  if (!(TOOL_CONDITIONS as readonly string[]).includes(condition)) {
    throw new Error("Pick a valid condition.");
  }
  if (description.trim().length > DESCRIPTION_MAX) {
    throw new Error(`Description must be at most ${DESCRIPTION_MAX} characters.`);
  }
}

/**
 * Public board data. Deliberately returns ONLY `name` and `category` — no
 * ids, no owner reference — because it is an unauthenticated public query
 * anyone can call. Authenticated views use `browse` instead.
 */
export const listAvailablePublic = query({
  args: {},
  handler: async (ctx) => {
    const available = await ctx.db
      .query("tools")
      .withIndex("by_status", (q) => q.eq("status", "available"))
      .collect();
    return available.map((tool) => ({
      name: tool.name,
      category: tool.category,
    }));
  },
});

/**
 * All tools for signed-in members, optionally filtered by category.
 *
 * An identity without a `users` row yet (first dashboard load after sign-in)
 * is still served: every listing simply has `isMine: false`. Provisioning
 * happens on the first write, so this must not throw.
 */
export const browse = query({
  args: { category: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const identity = await requireIdentity(ctx);
    const user = await findUserByClerkId(ctx, identity.subject);
    const tools = await ctx.db.query("tools").collect();
    const rows: Array<{
      _id: Doc<"tools">["_id"];
      name: string;
      category: string;
      condition: string;
      description: string;
      status: string;
      ownerName: string;
      trustedLender: boolean;
      isMine: boolean;
    }> = [];
    for (const tool of tools) {
      if (args.category !== undefined && tool.category !== args.category) {
        continue;
      }
      const owner = await ctx.db.get(tool.ownerId);
      rows.push({
        _id: tool._id,
        name: tool.name,
        category: tool.category,
        condition: tool.condition,
        description: tool.description,
        status: tool.status,
        ownerName: owner?.displayName ?? "Unknown member",
        trustedLender: owner?.trustedLender ?? false,
        isMine: user !== null && tool.ownerId === user._id,
      });
    }
    return rows;
  },
});

/** The caller's own listings (empty before the profile row exists). */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const identity = await requireIdentity(ctx);
    const user = await findUserByClerkId(ctx, identity.subject);
    if (user === null) {
      return [];
    }
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_owner", (q) => q.eq("ownerId", user._id))
      .collect();
    return tools.map((tool) => ({
      _id: tool._id,
      name: tool.name,
      category: tool.category,
      condition: tool.condition,
      description: tool.description,
      status: tool.status,
    }));
  },
});

export const create = mutation({
  args: {
    name: v.string(),
    category: v.string(),
    condition: v.string(),
    description: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    assertToolFields(args.name, args.category, args.condition, args.description);
    return await ctx.db.insert("tools", {
      ownerId: user._id,
      name: args.name.trim(),
      category: args.category,
      condition: args.condition,
      description: args.description.trim(),
      status: "available",
    });
  },
});

export const update = mutation({
  args: {
    toolId: v.id("tools"),
    name: v.string(),
    category: v.string(),
    condition: v.string(),
    description: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const tool = await ctx.db.get(args.toolId);
    if (tool === null) {
      throw new Error("Listing not found.");
    }
    if (tool.ownerId !== user._id) {
      throw new Error("You can only edit your own listings.");
    }
    assertToolFields(args.name, args.category, args.condition, args.description);
    await ctx.db.patch(tool._id, {
      name: args.name.trim(),
      category: args.category,
      condition: args.condition,
      description: args.description.trim(),
    });
  },
});

/**
 * Owner removes a listing (admins may too). Blocked while the tool is on
 * loan (an approved loan exists) — the loan must be returned first. Pending
 * requests on this tool are declined; closed requests stay as history.
 */
export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const tool = await ctx.db.get(args.toolId);
    if (tool === null) {
      throw new Error("Listing not found.");
    }
    if (tool.ownerId !== user._id && user.role !== "admin") {
      throw new Error("You can only remove your own listings.");
    }
    const approved = await ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) => q.eq("toolId", tool._id).eq("status", "approved"))
      .first();
    if (approved !== null) {
      throw new Error("This tool is currently borrowed — mark it returned first.");
    }
    const pending = await ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) => q.eq("toolId", tool._id).eq("status", "pending"))
      .collect();
    for (const loan of pending) {
      await ctx.db.patch(loan._id, { status: "declined", respondedAt: Date.now() });
    }
    await ctx.db.delete(tool._id);
  },
});
