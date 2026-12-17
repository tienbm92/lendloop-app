import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import {
  asUser,
  createMember,
  dayOffset,
  freshTest,
  makeAdmin,
} from "./helpers";

/**
 * Role checks and cross-user isolation, all enforced inside Convex
 * functions (the UI hiding buttons is never the security boundary).
 */

describe("unauthenticated access", () => {
  it("refuses writes and authenticated reads", async () => {
    const t = freshTest();
    await expect(
      t.mutation(api.tools.create, {
        name: "Ghost drill",
        category: "power_tools",
        condition: "good",
        description: "",
      }),
    ).rejects.toThrow(/signed in/i);
    await expect(t.query(api.tools.browse, {})).rejects.toThrow(/signed in/i);
    await expect(t.query(api.loans.incoming, {})).rejects.toThrow(/signed in/i);
  });
});

describe("tool ownership", () => {
  it("blocks editing and removing another member's listing", async () => {
    const t = freshTest();
    await createMember(t, "user_anna", "Anna");
    await createMember(t, "user_ben", "Ben");
    const anna = asUser(t, "user_anna");
    const ben = asUser(t, "user_ben");
    const toolId = await anna.mutation(api.tools.create, {
      name: "Tile cutter",
      category: "other",
      condition: "good",
      description: "",
    });
    await expect(
      ben.mutation(api.tools.update, {
        toolId,
        name: "Hijacked",
        category: "other",
        condition: "good",
        description: "",
      }),
    ).rejects.toThrow(/own listings/i);
    await expect(
      ben.mutation(api.tools.remove, { toolId }),
    ).rejects.toThrow(/own listings/i);
    const unchanged = await anna.query(api.tools.mine, {});
    expect(unchanged[0]?.name).toBe("Tile cutter");
  });

  it("scopes My listings to the caller", async () => {
    const t = freshTest();
    await createMember(t, "user_anna", "Anna");
    await createMember(t, "user_ben", "Ben");
    await asUser(t, "user_anna").mutation(api.tools.create, {
      name: "Scaffold",
      category: "other",
      condition: "fair",
      description: "",
    });
    const benTools = await asUser(t, "user_ben").query(api.tools.mine, {});
    expect(benTools).toHaveLength(0);
  });
});

describe("loan ownership", () => {
  it("only lets the tool owner approve/decline", async () => {
    const t = freshTest();
    await createMember(t, "user_anna", "Anna");
    await createMember(t, "user_ben", "Ben");
    await createMember(t, "user_carol", "Carol");
    const anna = asUser(t, "user_anna");
    const ben = asUser(t, "user_ben");
    const carol = asUser(t, "user_carol");
    const toolId = await anna.mutation(api.tools.create, {
      name: "Pressure washer",
      category: "power_tools",
      condition: "good",
      description: "",
    });
    const loanId = await ben.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(1),
      endDate: dayOffset(2),
    });
    // Carol (a stranger) cannot respond to Anna's incoming request.
    await expect(
      carol.mutation(api.loans.approve, { loanId }),
    ).rejects.toThrow(/owner/i);
    await expect(
      carol.mutation(api.loans.decline, { loanId }),
    ).rejects.toThrow(/owner/i);
    await expect(
      carol.mutation(api.loans.markReturned, { loanId }),
    ).rejects.toThrow(/owner/i);
    // The borrower cannot approve their own request either.
    await expect(
      ben.mutation(api.loans.approve, { loanId }),
    ).rejects.toThrow(/owner/i);
    // The actual owner can.
    await anna.mutation(api.loans.approve, { loanId });
  });

  it("scopes incoming and my-requests views", async () => {
    const t = freshTest();
    await createMember(t, "user_anna", "Anna");
    await createMember(t, "user_ben", "Ben");
    await createMember(t, "user_carol", "Carol");
    const anna = asUser(t, "user_anna");
    const ben = asUser(t, "user_ben");
    const toolId = await anna.mutation(api.tools.create, {
      name: "Ladder",
      category: "other",
      condition: "good",
      description: "",
    });
    await ben.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(1),
      endDate: dayOffset(2),
    });
    const annaIncoming = await anna.query(api.loans.incoming, {});
    const benIncoming = await ben.query(api.loans.incoming, {});
    const carolIncoming = await asUser(t, "user_carol").query(
      api.loans.incoming,
      {},
    );
    expect(annaIncoming).toHaveLength(1);
    expect(benIncoming).toHaveLength(0);
    expect(carolIncoming).toHaveLength(0);
    const benRequests = await ben.query(api.loans.mine, {});
    expect(benRequests).toHaveLength(1);
    const annaRequests = await anna.query(api.loans.mine, {});
    expect(annaRequests).toHaveLength(0);
  });
});

describe("admin role", () => {
  it("grants moderation powers only to admins", async () => {
    const t = freshTest();
    await createMember(t, "user_anna", "Anna");
    await createMember(t, "user_ben", "Ben");
    await createMember(t, "user_root", "Root");
    await makeAdmin(t, "user_root");
    const anna = asUser(t, "user_anna");
    const ben = asUser(t, "user_ben");
    const root = asUser(t, "user_root");
    const toolId = await anna.mutation(api.tools.create, {
      name: "Post driver",
      category: "power_tools",
      condition: "good",
      description: "",
    });
    const loanId = await ben.mutation(api.loans.request, {
      toolId,
      startDate: dayOffset(1),
      endDate: dayOffset(2),
    });
    await anna.mutation(api.loans.approve, { loanId });

    // Regular member: admin views and powers must fail.
    await expect(ben.query(api.admin.listAllLoans, {})).rejects.toThrow(
      /admins/i,
    );
    await expect(
      ben.mutation(api.admin.forceRemoveListing, { toolId }),
    ).rejects.toThrow(/admins/i);
    const annaId = (await anna.query(api.users.me, {}))?._id;
    if (annaId === undefined) {
      throw new Error("profile missing");
    }
    await expect(
      ben.mutation(api.admin.setTrustedLender, { userId: annaId, trusted: true }),
    ).rejects.toThrow(/admins/i);

    // Admin: sees all loans, removes a listing even while on loan.
    const allLoans = await root.query(api.admin.listAllLoans, {});
    expect(allLoans.some((row) => row._id === loanId)).toBe(true);
    await root.mutation(api.admin.forceRemoveListing, { toolId });
    const afterRemoval = await root.query(api.admin.listAllLoans, {});
    expect(afterRemoval.some((row) => row._id === loanId)).toBe(false);
  });

  it("reads the role from the database, not from client args", async () => {
    const t = freshTest();
    await createMember(t, "user_ben", "Ben");
    // `me` reports whatever the users row says — self-claiming admin does
    // nothing because no mutation accepts a role argument.
    const me = await asUser(t, "user_ben").query(api.users.me, {});
    expect(me?.role).toBe("user");
    await expect(
      asUser(t, "user_ben").query(api.admin.listMembers, {}),
    ).rejects.toThrow(/admins/i);
  });

  it("toggles the Trusted Lender flag from the admin only", async () => {
    const t = freshTest();
    await createMember(t, "user_anna", "Anna");
    await createMember(t, "user_root", "Root");
    await makeAdmin(t, "user_root");
    const anna = asUser(t, "user_anna");
    const root = asUser(t, "user_root");
    const annaId = (await anna.query(api.users.me, {}))?._id;
    if (annaId === undefined) {
      throw new Error("profile missing");
    }
    await root.mutation(api.admin.setTrustedLender, {
      userId: annaId,
      trusted: true,
    });
    const meAfter = await anna.query(api.users.me, {});
    expect(meAfter?.trustedLender).toBe(true);
    const listings = await root.query(api.tools.browse, {});
    void listings;
    await root.mutation(api.admin.setTrustedLender, {
      userId: annaId,
      trusted: false,
    });
    const meFinal = await anna.query(api.users.me, {});
    expect(meFinal?.trustedLender).toBe(false);
  });
});
