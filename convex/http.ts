import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { httpAction } from "./_generated/server";
import { todayUtc } from "./lib/dates";
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  verifySignedRequest,
} from "./lib/hmac";

/**
 * HTTP endpoints consumed by the n8n workflows (see n8n/workflows/).
 *
 * Every request must carry `x-lendloop-timestamp` + `x-lendloop-signature`
 * (HMAC-SHA256 over `${timestamp}.${rawBody}`). Signatures are verified over
 * the RAW body text — re-serializing parsed JSON would change bytes and break
 * verification, so the body is read once with `request.text()` and reused.
 */

const router = httpRouter();

/** Returns an error Response when verification fails, or null when OK. */
async function guard(request: Request, rawBody: string): Promise<Response | null> {
  const secret = process.env.N8N_SHARED_SECRET ?? "";
  if (secret === "") {
    return Response.json(
      { error: "server_misconfigured", detail: "N8N_SHARED_SECRET is not set" },
      { status: 500 },
    );
  }
  const result = await verifySignedRequest({
    secret,
    timestampHeader: request.headers.get(TIMESTAMP_HEADER),
    signatureHeader: request.headers.get(SIGNATURE_HEADER),
    rawBody,
    nowMs: Date.now(),
  });
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 401 });
  }
  return null;
}

/** GET /api/overdue-loans — approved loans whose return date has passed. */
router.route({
  path: "/api/overdue-loans",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const denied = await guard(request, "");
    if (denied !== null) {
      return denied;
    }
    const asOf = todayUtc(Date.now());
    const loans = await ctx.runQuery(internal.automation.overdueLoans, { asOf });
    return Response.json({ asOf, loans });
  }),
});

/**
 * POST /api/automation/reminders — the daily workflow reports a reminder it
 * attempted. Idempotency key = loan + reminder date (derived server-side),
 * so a retried run updates the same record instead of duplicating it.
 */
router.route({
  path: "/api/automation/reminders",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const rawBody = await request.text();
    const denied = await guard(request, rawBody);
    if (denied !== null) {
      return denied;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return Response.json({ error: "invalid_json" }, { status: 400 });
    }
    const parsed = payload as {
      loanId?: unknown;
      reminderDate?: unknown;
      delivered?: unknown;
      detail?: unknown;
    };
    if (
      typeof parsed.loanId !== "string" ||
      typeof parsed.reminderDate !== "string" ||
      typeof parsed.delivered !== "boolean"
    ) {
      return Response.json({ error: "missing_fields" }, { status: 400 });
    }
    try {
      const result = await ctx.runMutation(internal.automation.recordReminder, {
        loanId: parsed.loanId as Id<"loans">,
        reminderDate: parsed.reminderDate,
        delivered: parsed.delivered,
        detail:
          typeof parsed.detail === "string"
            ? parsed.detail.slice(0, 400)
            : "reminder via n8n",
      });
      return Response.json(result, { status: result.ok ? 200 : 404 });
    } catch (error) {
      return Response.json(
        {
          error: "rejected",
          detail: error instanceof Error ? error.message : String(error),
        },
        { status: 400 },
      );
    }
  }),
});

/**
 * POST /api/automation/delivery-failures — the n8n error workflow reports a
 * failed step so delivery problems are visible in the UI (never silent).
 */
router.route({
  path: "/api/automation/delivery-failures",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const rawBody = await request.text();
    const denied = await guard(request, rawBody);
    if (denied !== null) {
      return denied;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return Response.json({ error: "invalid_json" }, { status: 400 });
    }
    const parsed = payload as {
      loanId?: unknown;
      sourceKind?: unknown;
      dateKey?: unknown;
      detail?: unknown;
    };
    if (
      typeof parsed.loanId !== "string" ||
      typeof parsed.sourceKind !== "string" ||
      typeof parsed.dateKey !== "string"
    ) {
      return Response.json({ error: "missing_fields" }, { status: 400 });
    }
    try {
      const result = await ctx.runMutation(internal.automation.recordDeliveryFailure, {
        loanId: parsed.loanId as Id<"loans">,
        sourceKind: parsed.sourceKind.slice(0, 60),
        dateKey: parsed.dateKey,
        detail:
          typeof parsed.detail === "string"
            ? parsed.detail.slice(0, 400)
            : "n8n step failed",
      });
      return Response.json(result, { status: result.ok ? 200 : 404 });
    } catch (error) {
      return Response.json(
        {
          error: "rejected",
          detail: error instanceof Error ? error.message : String(error),
        },
        { status: 400 },
      );
    }
  }),
});

export default router;
