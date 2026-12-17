import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/**
 * Server-side identity resolution.
 *
 * Roles are read from the `users` table keyed by the Clerk subject claim of
 * the verified JWT — the client never sends a role. Clerk is configured with
 * the "convex" JWT template so `ctx.auth.getUserIdentity()` works (README).
 */

export async function findUserByClerkId(
  ctx: { db: QueryCtx["db"] | MutationCtx["db"] },
  clerkId: string,
): Promise<Doc<"users"> | null> {
  return await ctx.db
    .query("users")
    .withIndex("by_clerk_id", (q) => q.eq("clerkId", clerkId))
    .unique();
}

/** Current user row, or null when unauthenticated or not yet provisioned. */
export async function getCurrentUser(
  ctx: QueryCtx | MutationCtx,
): Promise<Doc<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (identity === null) {
    return null;
  }
  return await findUserByClerkId(ctx, identity.subject);
}

/**
 * Verified identity for auth-required QUERIES, throwing only when the caller
 * has no session. Unlike `requireUser` (mutations), it does NOT provision a
 * row — queries must not write. The returned subject may not have a `users`
 * row yet (first dashboard load right after sign-in, before `ensureMe`
 * commits); callers decide what that means (usually "no data of mine yet").
 */
export async function requireIdentity(
  ctx: QueryCtx,
): Promise<NonNullable<Awaited<ReturnType<QueryCtx["auth"]["getUserIdentity"]>>>> {
  const identity = await ctx.auth.getUserIdentity();
  if (identity === null) {
    throw new Error("You must be signed in.");
  }
  return identity;
}

/**
 * Current user for mutations. The row is provisioned on first write, so a
 * member's very first action after sign-in cannot fail with "profile missing".
 */
export async function requireUser(ctx: MutationCtx): Promise<Doc<"users">> {
  const identity = await ctx.auth.getUserIdentity();
  if (identity === null) {
    throw new Error("You must be signed in.");
  }
  const existing = await findUserByClerkId(ctx, identity.subject);
  if (existing !== null) {
    return existing;
  }
  const fallback = (identity.givenName ?? identity.name ?? "Neighbor").trim();
  const userId = await ctx.db.insert("users", {
    clerkId: identity.subject,
    displayName: fallback === "" ? "Neighbor" : fallback.slice(0, 60),
    role: "user",
    trustedLender: false,
  });
  const created = await ctx.db.get(userId);
  if (created === null) {
    // Unreachable within a committed transaction; keeps the type honest.
    throw new Error("Failed to create profile.");
  }
  return created;
}
