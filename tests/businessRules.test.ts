import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import {
  asUser,
  createMember,
  dayOffset,
  freshTest,
} from "./helpers";

/** Every business rule is enforced by the Convex functions themselves. */

async function setup() {
  const t = freshTest();
  await createMember(t, "user_anna", "Anna");
  await createMember(t, "user_ben", "Ben");
  await createMember(t, "user_carol", "Carol");
  const anna = asUser(t, "user_anna");
  const ben = asUser(t, "user_ben");
  const toolId = await anna.mutation(api.tools.create, {
    name: "Mitre saw",
    category: "power_tools",
    condition: "fair",
    description: "",
  });
  return { t, anna, ben, carol: asUser(t, "user_carol"), toolId };
}

describe("loan requests", () => {
  it("blocks borrowing your own tool", async () => {
    const { anna, toolId } = await setup();
    await expect(
      anna.mutation(api.loans.request, {
        toolId,
        startDate: dayOffset(1),
        endDate: dayOffset(2),
      }),
    ).rejects.toThrow(/own tool/i);
  });

  it("blocks past start dates", async () => {
    const { ben, toolId } = await setup();
    await expect(
      ben.mutation(api.loans.request, {
        toolId,
        startDate: dayOffset(-1),
        endDate: dayOffset(2),
      }),
    ).rejects.toThrow(/past/i);
  });

  it("blocks return before pick-up", async () => {
    const { ben, toolId } = await setup();
    await expect(
      ben.mutation(api.loans.request, {
        toolId,
        startDate: dayOffset(2),
        endDate: dayOffset(1),
      }),
    ).rejects.toThrow(/before/i);
  });

  it("blocks impossible calendar dates", async () => {
    const { ben, toolId } = await setup();
    await expect(
      ben.mutation(api.loans.request, {
        toolId,
        startDate: "2030-02-30",
        endDate: "2030-03-02",
      }),
    ).rejects.toThrow(/real calendar dates/i);
  });

  it("blocks requests whose window overlaps an approved loan", async () => {
    const { anna, ben, carol, toolId } = await setup();
    const loan = await ben.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(5),
      endDate: dayOffset(7),
    });
    await anna.mutation(api.loans.approve, { loanId: loan });
    await expect(
      carol.mutation(api.loans.request, {
        toolId,
        startDate: dayOffset(6),
        endDate: dayOffset(8),
      }),
    ).rejects.toThrow(/overlap/i);
  });
});

describe("approvals and transitions", () => {
  it("rejects approving a request that overlaps another approved loan", async () => {
    const { anna, ben, carol, toolId } = await setup();
    const loanBen = await ben.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(1),
      endDate: dayOffset(4),
    });
    const loanCarol = await carol.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(3),
      endDate: dayOffset(6),
    });
    await anna.mutation(api.loans.approve, { loanId: loanBen });
    await expect(
      anna.mutation(api.loans.approve, { loanId: loanCarol }),
    ).rejects.toThrow(/overlap|covers/i);
  });

  it("only allows pending → approved/declined and approved → returned", async () => {
    const { anna, ben, toolId } = await setup();
    const loan = await ben.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(1),
      endDate: dayOffset(2),
    });
    // pending cannot be returned directly
    await expect(
      anna.mutation(api.loans.markReturned, { loanId: loan }),
    ).rejects.toThrow(/Only approved loans/i);
    await anna.mutation(api.loans.approve, { loanId: loan });
    // approved cannot be approved or declined again
    await expect(
      anna.mutation(api.loans.approve, { loanId: loan }),
    ).rejects.toThrow(/Only pending requests can be approved/i);
    await expect(
      anna.mutation(api.loans.decline, { loanId: loan }),
    ).rejects.toThrow(/Only pending requests can be declined/i);
    await anna.mutation(api.loans.markReturned, { loanId: loan });
    // returned is final
    await expect(
      anna.mutation(api.loans.markReturned, { loanId: loan }),
    ).rejects.toThrow(/Only approved loans/i);
  });

  it("blocks approving a window that already fully passed", async () => {
    const { t, anna, ben, toolId } = await setup();
    const loan = await ben.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(1),
      endDate: dayOffset(2),
    });
    // Simulate the calendar moving past the window (data-only patch).
    await t.run(async (ctx) => {
      await ctx.db.patch(loan, {
        startDate: dayOffset(-5),
        endDate: dayOffset(-3),
      });
    });
    await expect(
      anna.mutation(api.loans.approve, { loanId: loan }),
    ).rejects.toThrow(/already passed/i);
  });
});

describe("removing listings", () => {
  it("blocks the owner while the tool is on loan, allows after return", async () => {
    const { anna, ben, toolId } = await setup();
    const loan = await ben.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(1),
      endDate: dayOffset(2),
    });
    await anna.mutation(api.loans.approve, { loanId: loan });
    await expect(
      anna.mutation(api.tools.remove, { toolId }),
    ).rejects.toThrow(/currently borrowed/i);
    await anna.mutation(api.loans.markReturned, { loanId: loan });
    await anna.mutation(api.tools.remove, { toolId });
    const remaining = await anna.query(api.tools.mine, {});
    expect(remaining).toHaveLength(0);
  });

  it("declines pending requests when the owner removes the listing", async () => {
    const { anna, ben, carol, toolId } = await setup();
    await ben.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(1),
      endDate: dayOffset(2),
    });
    await carol.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(4),
      endDate: dayOffset(5),
    });
    await anna.mutation(api.tools.remove, { toolId });
    const benLoans = await ben.query(api.loans.mine, {});
    expect(benLoans.every((loan) => loan.status === "declined")).toBe(true);
  });

  it("validates tool fields server-side", async () => {
    const { anna } = await setup();
    await expect(
      anna.mutation(api.tools.create, {
        name: "x",
        category: "power_tools",
        condition: "good",
        description: "",
      }),
    ).rejects.toThrow(/2-80/i);
    await expect(
      anna.mutation(api.tools.create, {
        name: "Real name",
        category: "weapons",
        condition: "good",
        description: "",
      }),
    ).rejects.toThrow(/valid category/i);
    await expect(
      anna.mutation(api.tools.create, {
        name: "Real name",
        category: "garden",
        condition: "mint",
        description: "",
      }),
    ).rejects.toThrow(/valid condition/i);
  });
});
