import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { getCurrentUser } from "./lib/auth";

/** The signed-in user's profile, or null. Used by the UI for role gating. */
export const me = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (user === null) {
      return null;
    }
    return {
      _id: user._id,
      displayName: user.displayName,
      role: user.role,
      trustedLender: user.trustedLender,
    };
  },
});

/**
 * Refresh my profile row after sign-in (display name sync). The row itself is
 * created lazily on first write (see lib/auth.ts `requireUser`), so this is
 * only about keeping the name up to date.
 */
export const ensureMe = mutation({
  args: { displayName: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (identity === null) {
      throw new Error("You must be signed in.");
    }
    const raw = args.displayName ?? identity.givenName ?? identity.name ?? "Neighbor";
    const name = raw.trim().slice(0, 60);
    const existing = await getCurrentUser(ctx);
    if (existing === null) {
      await ctx.db.insert("users", {
        clerkId: identity.subject,
        displayName: name === "" ? "Neighbor" : name,
        role: "user",
        trustedLender: false,
      });
      return;
    }
    if (name !== "" && existing.displayName !== name) {
      await ctx.db.patch(existing._id, { displayName: name });
    }
  },
});
