import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * LendLoop data model.
 *
 * Design notes:
 * - `users.clerkId` is the only auth identity we store. Clerk's JWT `sub`
 *   maps to it; roles live here (server-side), never on the client.
 * - `loans` is the single source of truth for who has which tool. A tool's
 *   `status` field is a cache of the latest loan transition so the public
 *   board can filter cheaply (see `tools.ts` for how it is updated).
 * - `automationEvents` is an append-mostly log of what the n8n automations
 *   did, keyed by an idempotency key so retries never duplicate rows.
 */

export const TOOL_CATEGORIES = [
  "power_tools",
  "garden",
  "kitchen",
  "camping",
  "other",
] as const;
export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

export const TOOL_CONDITIONS = ["excellent", "good", "fair", "poor"] as const;
export type ToolCondition = (typeof TOOL_CONDITIONS)[number];

export const LOAN_STATUSES = [
  "pending",
  "approved",
  "declined",
  "returned",
] as const;
export type LoanStatus = (typeof LOAN_STATUSES)[number];

export const EVENT_KINDS = [
  "loan_requested",
  "loan_approved",
  "loan_declined",
  "loan_returned",
  "overdue_reminder",
  "delivery_error",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const EVENT_STATUSES = [
  "delivered",
  "failed",
  "skipped",
] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export default defineSchema({
  users: defineTable({
    // Clerk user id (`sub` claim of the "convex" JWT template).
    clerkId: v.string(),
    displayName: v.string(),
    role: v.union(v.literal("user"), v.literal("admin")),
    trustedLender: v.boolean(),
  })
    .index("by_clerk_id", ["clerkId"])
    .searchIndex("search_display_name", {
      searchField: "displayName",
    }),

  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: v.string(),
    condition: v.string(),
    description: v.string(),
    status: v.union(v.literal("available"), v.literal("borrowed")),
  })
    .index("by_owner", ["ownerId"])
    .index("by_status", ["status"]),

  loans: defineTable({
    toolId: v.id("tools"),
    requesterId: v.id("users"),
    // Snapshot of the tool owner at request time so approve/decline checks
    // and notification lookups never need a join on a mutable row.
    ownerId: v.id("users"),
    // Loan windows are calendar days, stored as UTC ISO dates ("2026-06-01")
    // so comparisons are plain string ordering and stay timezone-stable.
    startDate: v.string(),
    endDate: v.string(),
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("declined"),
      v.literal("returned"),
    ),
    createdAt: v.number(),
    respondedAt: v.optional(v.number()),
  })
    .index("by_tool", ["toolId"])
    .index("by_tool_status", ["toolId", "status"])
    .index("by_requester", ["requesterId"])
    .index("by_owner", ["ownerId"])
    .index("by_status", ["status"]),

  automationEvents: defineTable({
    loanId: v.id("loans"),
    kind: v.string(),
    status: v.string(),
    // `${loanId}:${kind}:${dayKey}` — retries from n8n or the Convex action
    // collapse onto the same row instead of creating duplicates.
    idempotencyKey: v.string(),
    detail: v.string(),
    attempts: v.number(),
    updatedAt: v.number(),
  })
    .index("by_idempotency_key", ["idempotencyKey"])
    .index("by_loan", ["loanId"]),
});
