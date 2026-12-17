import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  signRequest,
} from "../convex/lib/hmac";
import {
  asUser,
  createMember,
  dayOffset,
  freshTest,
  seededLoan,
  today,
  type Test,
} from "./helpers";

/**
 * The machine-to-machine channel with n8n: endpoints must refuse
 * anything unsigned, and write-backs must be idempotent per loan+day.
 */

const SECRET = "integration-test-shared-secret";

function setSecret() {
  process.env.N8N_SHARED_SECRET = SECRET;
}

async function signedHeaders(rawBody: string, timestamp = String(Date.now())) {
  const signature = await signRequest(SECRET, timestamp, rawBody);
  return {
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: signature,
  };
}

async function eventRows(t: Test, loanId: Id<"loans">) {
  return t.run(async (ctx) => {
    const all = await ctx.db.query("automationEvents").collect();
    return all
      .filter((event) => event.loanId === loanId)
      .map((event) => ({
        kind: event.kind,
        status: event.status,
        idempotencyKey: event.idempotencyKey,
        attempts: event.attempts,
      }));
  });
}

/** An approved loan whose window has already passed (overdue). */
async function overdueLoan() {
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

beforeEach(() => {
  setSecret();
});

afterEach(() => {
  delete process.env.N8N_SHARED_SECRET;
  delete process.env.N8N_LOAN_WEBHOOK_URL;
  vi.unstubAllGlobals();
});

describe("GET /api/overdue-loans", () => {
  it("returns overdue loans to a correctly signed request", async () => {
    const { t, loanId } = await overdueLoan();
    const response = await t.fetch("/api/overdue-loans", {
      headers: await signedHeaders(""),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      asOf: string;
      loans: Array<{ loanId: string; toolName: string; requesterClerkId: string }>;
    };
    expect(body.asOf).toBe(today());
    const found = body.loans.find((row) => row.loanId === loanId);
    expect(found?.toolName).toBe("Cordless drill");
    expect(found?.requesterClerkId).toBe("user_ben");
    // Data minimization: no descriptions, no emails.
    expect(JSON.stringify(body)).not.toMatch(/description|email/i);
  });

  it("omits loans that are not overdue", async () => {
    const { t, loanId } = await seededLoan({ approve: true });
    const response = await t.fetch("/api/overdue-loans", {
      headers: await signedHeaders(""),
    });
    const body = (await response.json()) as { loans: Array<{ loanId: string }> };
    expect(body.loans.find((row) => row.loanId === loanId)).toBeUndefined();
  });

  it("rejects a request signed with the wrong secret", async () => {
    const { t } = await overdueLoan();
    const timestamp = String(Date.now());
    const bad = await signRequest("wrong-secret", timestamp, "");
    const response = await t.fetch("/api/overdue-loans", {
      headers: { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: bad },
    });
    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: string }).error).toBe(
      "signature_mismatch",
    );
  });

  it("rejects a replayed (expired) request", async () => {
    const { t, loanId } = await overdueLoan();
    // First delivery works.
    const ok = await t.fetch("/api/overdue-loans", {
      headers: await signedHeaders(""),
    });
    expect(ok.status).toBe(200);
    // Then replay an old captured request ten minutes later.
    const oldTimestamp = String(Date.now() - 10 * 60 * 1000);
    const replayHeaders = await signedHeaders("", oldTimestamp);
    const replay = await t.fetch("/api/overdue-loans", {
      headers: replayHeaders,
    });
    expect(replay.status).toBe(401);
    expect(((await replay.json()) as { error: string }).error).toBe("expired");
    void loanId;
  });

  it("rejects missing headers", async () => {
    const { t } = await overdueLoan();
    const response = await t.fetch("/api/overdue-loans", {});
    expect(response.status).toBe(401);
    expect(((await response.json()) as { error: string }).error).toBe(
      "missing_headers",
    );
  });
});

describe("POST /api/automation/reminders", () => {
  it("records a reminder and deduplicates retries for the same day", async () => {
    const { t, loanId } = await overdueLoan();
    const body = JSON.stringify({
      loanId,
      reminderDate: today(),
      delivered: true,
      detail: "reminder sent via n8n (mock)",
    });
    const first = await t.fetch("/api/automation/reminders", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(await signedHeaders(body)),
      },
      body,
    });
    expect(first.status).toBe(200);
    expect(((await first.json()) as { status: string }).status).toBe("recorded");

    // n8n retries the exact same day — same loan+date key, one row only.
    const second = await t.fetch("/api/automation/reminders", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(await signedHeaders(body)),
      },
      body,
    });
    expect(second.status).toBe(200);
    expect(((await second.json()) as { status: string }).status).toBe(
      "already_recorded",
    );
    const rows = await eventRows(t, loanId);
    expect(
      rows.filter((row) => row.kind === "overdue_reminder"),
    ).toHaveLength(1);
  });

  it("rejects a tampered body whose signature does not match", async () => {
    const { t, loanId } = await overdueLoan();
    const signedBody = JSON.stringify({
      loanId,
      reminderDate: today(),
      delivered: true,
    });
    const headers = await signedHeaders(signedBody);
    const response = await t.fetch("/api/automation/reminders", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: signedBody.replace("true", "false"),
    });
    expect(response.status).toBe(401);
  });

  it("refuses reminders for loans that are no longer active", async () => {
    const { t, anna, loanId } = await seededLoan({ approve: true });
    await asUser(t, anna).mutation(api.loans.markReturned, { loanId });
    const body = JSON.stringify({
      loanId,
      reminderDate: today(),
      delivered: true,
    });
    const response = await t.fetch("/api/automation/reminders", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(await signedHeaders(body)),
      },
      body,
    });
    expect(response.status).toBe(404);
    expect(((await response.json()) as { reason: string }).reason).toBe(
      "not_active",
    );
  });
});

describe("POST /api/automation/delivery-failures", () => {
  it("stores an error reported by the n8n error workflow", async () => {
    const { t, loanId } = await seededLoan({ approve: true });
    const body = JSON.stringify({
      loanId,
      sourceKind: "loan_approved",
      dateKey: today(),
      detail: "HTTP 502 from notifier",
    });
    const response = await t.fetch("/api/automation/delivery-failures", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(await signedHeaders(body)),
      },
      body,
    });
    expect(response.status).toBe(200);
    const rows = await eventRows(t, loanId);
    const error = rows.find((row) => row.kind === "delivery_error");
    expect(error?.status).toBe("failed");
  });

  it("counts a retried report on the same row instead of adding one", async () => {
    const { t, loanId } = await seededLoan({ approve: true });
    const body = JSON.stringify({
      loanId,
      sourceKind: "loan_approved",
      dateKey: today(),
      detail: "HTTP 502 from notifier",
    });
    for (let i = 0; i < 3; i += 1) {
      await t.fetch("/api/automation/delivery-failures", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(await signedHeaders(body)),
        },
        body,
      });
    }
    const errors = (await eventRows(t, loanId)).filter(
      (row) => row.kind === "delivery_error",
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]?.attempts).toBe(3);
  });
});

describe("outbound dispatch (Convex → n8n)", () => {
  const dispatchArgs = (loanId: Id<"loans">) => ({
    loanId,
    kind: "loan_requested",
    toolName: "Cordless drill",
    loanStatus: "pending",
    startDate: dayOffset(1),
    endDate: dayOffset(3),
    requesterClerkId: "user_ben",
    ownerClerkId: "user_anna",
  });

  it("marks the event skipped when the webhook is not configured", async () => {
    const { t, loanId } = await seededLoan({});
    const result = await t.action(internal.automation.dispatchLoanEvent, dispatchArgs(loanId));
    expect(result.status).toBe("skipped");
    const rows = await eventRows(t, loanId);
    expect(rows.find((row) => row.kind === "loan_requested")?.status).toBe(
      "skipped",
    );
  });

  it("sends a signed webhook and records delivery on success", async () => {
    process.env.N8N_LOAN_WEBHOOK_URL = "https://n8n.invalid/webhook/loan-events";
    const fetchMock = vi.fn(async () => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { t, loanId } = await seededLoan({});
    const result = await t.action(internal.automation.dispatchLoanEvent, dispatchArgs(loanId));
    expect(result.status).toBe("delivered");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body: string },
    ];
    expect(init.headers[TIMESTAMP_HEADER]).toMatch(/^\d+$/);
    expect(init.headers[SIGNATURE_HEADER]).toMatch(/^[0-9a-f]{64}$/);
    const sent = JSON.parse(init.body) as Record<string, unknown>;
    expect(sent.event).toBe("loan_requested");
    expect(Object.keys(sent).sort()).toEqual(
      [
        "endDate",
        "event",
        "loanId",
        "loanStatus",
        "ownerClerkId",
        "requesterClerkId",
        "startDate",
        "toolName",
      ].sort(),
    );
    const rows = await eventRows(t, loanId);
    expect(rows.find((row) => row.kind === "loan_requested")?.status).toBe(
      "delivered",
    );
  });

  it("retries a bounded number of times and records failure loudly", async () => {
    process.env.N8N_LOAN_WEBHOOK_URL = "https://n8n.invalid/webhook/loan-events";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 500 })),
    );
    const { t, loanId } = await seededLoan({});
    const result = await t.action(internal.automation.dispatchLoanEvent, dispatchArgs(loanId));
    expect(result.status).toBe("failed");
    const rows = await eventRows(t, loanId);
    const event = rows.find((row) => row.kind === "loan_requested");
    expect(event?.status).toBe("failed");
    expect(event?.attempts).toBe(3);
    expect(event?.idempotencyKey).toBe(`${loanId}:loan_requested`);
  });

  it("does not re-dispatch an event already marked delivered", async () => {
    process.env.N8N_LOAN_WEBHOOK_URL = "https://n8n.invalid/webhook/loan-events";
    const fetchMock = vi.fn(async () => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { t, loanId } = await seededLoan({});
    await t.action(internal.automation.dispatchLoanEvent, dispatchArgs(loanId));
    fetchMock.mockClear();
    const again = await t.action(internal.automation.dispatchLoanEvent, dispatchArgs(loanId));
    expect(again.status).toBe("already_delivered");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("loan mutations schedule the dispatch automatically", async () => {
    process.env.N8N_LOAN_WEBHOOK_URL = "https://n8n.invalid/webhook/loan-events";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 200 })));
    const t = freshTest();
    await createMember(t, "user_anna", "Anna");
    await createMember(t, "user_ben", "Ben");
    const anna = asUser(t, "user_anna");
    const toolId = await anna.mutation(api.tools.create, {
      name: "Shop vac",
      category: "other",
      condition: "good",
      description: "",
    });
    // Scheduled functions run off timers: fake them, create the request,
    // then let every due timer fire and wait for the in-flight actions.
    vi.useFakeTimers();
    try {
      const loanId = await asUser(t, "user_ben").mutation(api.loans.request, {
        toolId,
        startDate: dayOffset(1),
        endDate: dayOffset(2),
      });
      await vi.runAllTimersAsync();
      await t.finishInProgressScheduledFunctions();
      const rows = await eventRows(t, loanId);
      expect(rows.some((row) => row.kind === "loan_requested")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects malformed reminder payloads", async () => {
    const { t } = await overdueLoan();
    const body = "{not json";
    const response = await t.fetch("/api/automation/reminders", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(await signedHeaders(body)),
      },
      body,
    });
    expect(response.status).toBe(400);
  });
});

describe("recentEvents visibility", () => {
  it("lets participants read events and strangers get none", async () => {
    process.env.N8N_LOAN_WEBHOOK_URL = "https://n8n.invalid/webhook/loan-events";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 200 })));
    const { t, anna, ben, loanId } = await seededLoan({});
    // Record one event synchronously (the scheduled path is covered above).
    await t.action(internal.automation.dispatchLoanEvent, {
      loanId,
      kind: "loan_requested",
      toolName: "Cordless drill",
      loanStatus: "pending",
      startDate: dayOffset(1),
      endDate: dayOffset(3),
      requesterClerkId: ben,
      ownerClerkId: anna,
    });
    const asAnna = await asUser(t, anna).query(api.automation.recentEvents, {
      loanId,
    });
    const asBen = await asUser(t, ben).query(api.automation.recentEvents, {
      loanId,
    });
    await createMember(t, "user_carol", "Carol");
    const asCarol = await asUser(t, "user_carol").query(
      api.automation.recentEvents,
      { loanId },
    );
    expect(asAnna.length).toBeGreaterThan(0);
    expect(asBen).toEqual(asAnna);
    expect(asCarol).toEqual([]);
  });
});
