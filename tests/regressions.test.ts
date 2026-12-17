import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signRequest } from "../convex/lib/hmac";
import {
  asUser,
  createMember,
  dayOffset,
  freshTest,
  seededLoan,
  today,
} from "./helpers";

/**
 * Regression tests:
 * - first dashboard load of a brand-new identity (no `users` row yet);
 * - tool status is recomputed from the database on return;
 * - the overdue endpoint does not offer a loan already reminded that day.
 */

const SECRET = "regression-test-secret";

beforeEach(() => {
  process.env.N8N_SHARED_SECRET = SECRET;
});

afterEach(() => {
  delete process.env.N8N_SHARED_SECRET;
});

async function signedHeaders(rawBody: string) {
  const timestamp = String(Date.now());
  return {
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: await signRequest(SECRET, timestamp, rawBody),
  };
}

describe("identity without a provisioned users row", () => {
  it("signed-out callers are still rejected", async () => {
    const t = freshTest();
    await expect(t.query(api.tools.browse, {})).rejects.toThrow(/signed in/i);
    await expect(t.query(api.tools.mine, {})).rejects.toThrow(/signed in/i);
    await expect(t.query(api.loans.incoming, {})).rejects.toThrow(/signed in/i);
    await expect(t.query(api.loans.mine, {})).rejects.toThrow(/signed in/i);
  });

  it("serves queries for a new sign-in whose profile row does not exist yet", async () => {
    const t = freshTest();
    await createMember(t, "user_anna", "Anna");
    await createMember(t, "user_ben", "Ben");
    const anna = asUser(t, "user_anna");
    const toolId = await anna.mutation(api.tools.create, {
      name: "Ladder",
      category: "garden",
      condition: "good",
      description: "",
    });
    const loanId = await asUser(t, "user_ben").mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(1),
      endDate: dayOffset(2),
    });

    // "user_new" has a valid Clerk session but never wrote anything, so the
    // lazy provisioning in requireUser/ensureMe has not created a row yet.
    const newcomer = asUser(t, "user_new");
    const browse = await newcomer.query(api.tools.browse, {});
    expect(browse).toHaveLength(1);
    expect(browse[0]?.isMine).toBe(false);
    expect(browse[0]?.name).toBe("Ladder");
    expect(await newcomer.query(api.tools.mine, {})).toEqual([]);
    expect(await newcomer.query(api.loans.incoming, {})).toEqual([]);
    expect(await newcomer.query(api.loans.mine, {})).toEqual([]);
    expect(
      await newcomer.query(api.automation.recentEvents, { loanId }),
    ).toEqual([]);

    // Signed-out stays a hard error on the same queries.
    await expect(t.query(api.automation.recentEvents, { loanId })).rejects.toThrow(
      /signed in/i,
    );
    await expect(t.query(api.tools.browse, {})).rejects.toThrow(/signed in/i);
  });

  it("a mutation still provisions the row on the user's first write", async () => {
    const t = freshTest();
    await createMember(t, "user_anna", "Anna");
    const anna = asUser(t, "user_anna");
    const toolId = await anna.mutation(api.tools.create, {
      name: "Wheelbarrow",
      category: "garden",
      condition: "fair",
      description: "",
    });
    const newcomer = asUser(t, "user_new");
    const loanId = await newcomer.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(1),
      endDate: dayOffset(2),
    });
    // After the write the row exists, so mine/incoming are usable.
    expect(await newcomer.query(api.loans.mine, {})).toHaveLength(1);
    expect(await anna.query(api.loans.incoming, {})).toHaveLength(1);
    expect(loanId).toBeTruthy();
  });
});

describe("markReturned recomputes tool status from the database", () => {
  it("keeps the tool borrowed while another approved loan is still out", async () => {
    const t = freshTest();
    await createMember(t, "user_anna", "Anna");
    await createMember(t, "user_ben", "Ben");
    const anna = asUser(t, "user_anna");
    const ben = asUser(t, "user_ben");
    const toolId = await anna.mutation(api.tools.create, {
      name: "Pressure washer",
      category: "power_tools",
      condition: "good",
      description: "",
    });
    // Two non-overlapping windows may both be approved (the overlap rule only
    // forbids intersecting ones).
    const firstLoan = await ben.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(1),
      endDate: dayOffset(2),
    });
    const secondLoan = await ben.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(5),
      endDate: dayOffset(6),
    });
    await anna.mutation(api.loans.approve, { loanId: firstLoan });
    await anna.mutation(api.loans.approve, { loanId: secondLoan });

    const statusOf = () =>
      t.run(async (ctx) => (await ctx.db.get(toolId))?.status);

    await anna.mutation(api.loans.markReturned, { loanId: firstLoan });
    expect(await statusOf()).toBe("borrowed"); // secondLoan is still approved

    await anna.mutation(api.loans.markReturned, { loanId: secondLoan });
    expect(await statusOf()).toBe("available");
  });
});

describe("the overdue list does not offer already-reminded loans", () => {
  /** An approved loan whose window has passed. */
  async function overdueSeed() {
    const seeded = await seededLoan({
      start: dayOffset(1),
      end: dayOffset(2),
      approve: true,
    });
    await seeded.t.run(async (ctx) => {
      await ctx.db.patch(seeded.loanId, {
        startDate: dayOffset(-4),
        endDate: dayOffset(-2),
      });
    });
    return seeded;
  }

  async function listed(t: ReturnType<typeof freshTest>, loanId: string) {
    const response = await t.fetch("/api/overdue-loans", {
      headers: await signedHeaders(""),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { loans: Array<{ loanId: string }> };
    return body.loans.some((row) => row.loanId === loanId);
  }

  it("drops a loan once its reminder for today is recorded as delivered", async () => {
    const { t, loanId } = await overdueSeed();
    expect(await listed(t, loanId)).toBe(true);

    const body = JSON.stringify({
      loanId,
      reminderDate: today(),
      delivered: true,
      detail: "mock send",
    });
    const ack = await t.fetch("/api/automation/reminders", {
      method: "POST",
      headers: { "content-type": "application/json", ...(await signedHeaders(body)) },
      body,
    });
    expect(ack.status).toBe(200);

    // Same-day re-run of the workflow: the loan is no longer offered, so the
    // borrower cannot be notified twice for the same day.
    expect(await listed(t, loanId)).toBe(false);
  });

  it("keeps a loan listed when the earlier reminder attempt failed", async () => {
    const { t, loanId } = await overdueSeed();
    await t.mutation(internal.automation.recordReminder, {
      loanId,
      reminderDate: today(),
      delivered: false,
      detail: "mock channel down",
    });
    expect(await listed(t, loanId)).toBe(true);
  });

  it("records the later success after a failed attempt, so it stops being listed", async () => {
    const { t, loanId } = await overdueSeed();
    const report = (delivered: boolean) =>
      t.mutation(internal.automation.recordReminder, {
        loanId,
        reminderDate: today(),
        delivered,
        detail: delivered ? "sent" : "mock channel down",
      });
    await report(false);
    await report(true);
    expect(await listed(t, loanId)).toBe(false);
    // A late, stale failure report must not undo a delivered reminder.
    await report(false);
    expect(await listed(t, loanId)).toBe(false);
  });
});
