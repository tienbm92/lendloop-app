import { convexTest } from "convex-test";
import type { TestConvex } from "convex-test";
import { api, internal } from "../convex/_generated/api";
import type { DataModel, Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";

/**
 * Shared fixtures for the convex-test suites.
 *
 * The glob must include `convex/_generated` — convex-test uses it to find the
 * module root, and it maps `api.foo.bar` onto `convex/foo.ts`.
 */
const modules = import.meta.glob("../convex/**/*.ts");

export type Test = TestConvex<typeof schema>;

export function freshTest(): Test {
  return convexTest(schema, modules);
}

/** A Clerk-like identity for a given subject id. */
export function asUser(t: Test, clerkId: string) {
  return t.withIdentity({ subject: clerkId });
}

/** Provision a member profile the way the app does after sign-in. */
export async function createMember(
  t: Test,
  clerkId: string,
  displayName: string,
): Promise<void> {
  await asUser(t, clerkId).mutation(api.users.ensureMe, { displayName });
}

/** Promote a member to admin through the internal path (as README documents). */
export async function makeAdmin(t: Test, clerkId: string): Promise<void> {
  await t.mutation(internal.admin.grantAdmin, { clerkId, admin: true });
}

const DAY_MS = 86_400_000;

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** UTC date string `n` days from now (negative = in the past). */
export function dayOffset(n: number): string {
  return new Date(Date.now() + n * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Ann lists a drill; Ben requests it for [start, end]; optionally approved.
 * Returns ids for assertions.
 */
export async function seededLoan(opts: {
  start?: string;
  end?: string;
  approve?: boolean;
}): Promise<{
  t: Test;
  toolId: Id<"tools">;
  loanId: Id<"loans">;
  anna: string;
  ben: string;
}> {
  const t = freshTest();
  await createMember(t, "user_anna", "Anna");
  await createMember(t, "user_ben", "Ben");
  const anna = asUser(t, "user_anna");
  const ben = asUser(t, "user_ben");
  const toolId = await anna.mutation(api.tools.create, {
    name: "Cordless drill",
    category: "power_tools",
    condition: "good",
    description: "18V, two batteries included.",
  });
  const start = opts.start ?? dayOffset(1);
  const end = opts.end ?? dayOffset(3);
  const loanId = await ben.mutation(api.loans.request, {
    toolId,
    startDate: start,
    endDate: end,
  });
  if (opts.approve) {
    await anna.mutation(api.loans.approve, { loanId });
  }
  return { t, toolId, loanId, anna: "user_anna", ben: "user_ben" };
}

export type DataModelFor<T = DataModel> = T;
