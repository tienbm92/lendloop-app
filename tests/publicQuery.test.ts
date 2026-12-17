import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { asUser, createMember, dayOffset, freshTest } from "./helpers";

/** The public query must not leak anything beyond name+category. */

async function seededTools() {
  const t = freshTest();
  await createMember(t, "user_anna", "Anna");
  await createMember(t, "user_ben", "Ben");
  const anna = asUser(t, "user_anna");
  const ben = asUser(t, "user_ben");
  const available = await anna.mutation(api.tools.create, {
    name: "Box fan",
    category: "kitchen",
    condition: "good",
    description: "Big orange fan.",
  });
  const borrowed = await ben.mutation(api.tools.create, {
    name: "Hedge trimmer",
    category: "garden",
    condition: "fair",
    description: "Mains powered.",
  });
  const loan = await anna.mutation(api.loans.request, {
    toolId: borrowed,
    // Today-to-today window: legal to request *and* already on loan now.
    startDate: dayOffset(0),
    endDate: dayOffset(0),
  });
  await ben.mutation(api.loans.approve, { loanId: loan });
  return { t, available, borrowed };
}

describe("public board query", () => {
  it("works without authentication", async () => {
    const { t } = await seededTools();
    const tools = await t.query(api.tools.listAvailablePublic, {});
    expect(tools.length).toBeGreaterThan(0);
  });

  it("exposes only name and category — no ids, owner, condition, description", async () => {
    const { t } = await seededTools();
    const tools = await t.query(api.tools.listAvailablePublic, {});
    for (const tool of tools) {
      expect(Object.keys(tool).sort()).toEqual(["category", "name"]);
    }
    const json = JSON.stringify(tools);
    expect(json).not.toMatch(/anna|user_|description|owner|_id|condition/i);
  });

  it("omits tools that are currently borrowed", async () => {
    const { t, borrowed } = await seededTools();
    const tools = await t.query(api.tools.listAvailablePublic, {});
    expect(tools.some((tool) => tool.name === "Hedge trimmer")).toBe(false);
    // Sanity check that the tool exists for signed-in members.
    const browsed = await asUser(t, "user_ben").query(api.tools.browse, {});
    expect(browsed.some((tool) => tool._id === borrowed)).toBe(true);
  });
});
