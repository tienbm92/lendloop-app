import { describe, expect, it } from "vitest";
import {
  MAX_CLOCK_SKEW_MS,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  canonicalMessage,
  constantTimeEqual,
  signRequest,
  verifySignedRequest,
} from "../convex/lib/hmac";

/**
 * Signature verification rules for the Convex <-> n8n channel:
 * valid round-trip, wrong secret, tampered body, replay/expiry, malformed
 * inputs, constant-time comparator sanity.
 */

const SECRET = "unit-test-secret-not-a-real-one";
const NOW = 1_765_000_000_000; // fixed clock keeps expiry math exact
const BODY = JSON.stringify({ hello: "world", n: 42 });

async function sign(secret: string, timestamp: string, body: string) {
  return signRequest(secret, timestamp, body);
}

describe("signRequest / verifySignedRequest", () => {
  it("accepts a correctly signed request within the skew window", async () => {
    const timestamp = String(NOW);
    const signature = await sign(SECRET, timestamp, BODY);
    const result = await verifySignedRequest({
      secret: SECRET,
      timestampHeader: timestamp,
      signatureHeader: signature,
      rawBody: BODY,
      nowMs: NOW + 60_000,
    });
    expect(result).toEqual({ ok: true, reason: null });
  });

  it("produces lowercase 64-char hex (SHA-256)", async () => {
    const signature = await sign(SECRET, String(NOW), BODY);
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects a signature made with the wrong secret", async () => {
    const timestamp = String(NOW);
    const signature = await sign("attacker-secret", timestamp, BODY);
    const result = await verifySignedRequest({
      secret: SECRET,
      timestampHeader: timestamp,
      signatureHeader: signature,
      rawBody: BODY,
      nowMs: NOW,
    });
    expect(result).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects a tampered body even with a valid timestamp", async () => {
    const timestamp = String(NOW);
    const signature = await sign(SECRET, timestamp, BODY);
    const result = await verifySignedRequest({
      secret: SECRET,
      timestampHeader: timestamp,
      signatureHeader: signature,
      rawBody: BODY.replace("world", "evilt"),
      nowMs: NOW,
    });
    expect(result).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects a replayed request past the freshness window", async () => {
    const timestamp = String(NOW - MAX_CLOCK_SKEW_MS - 1);
    const signature = await sign(SECRET, timestamp, BODY);
    const result = await verifySignedRequest({
      secret: SECRET,
      timestampHeader: timestamp,
      signatureHeader: signature,
      rawBody: BODY,
      nowMs: NOW,
    });
    expect(result).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects a far-future timestamp (also a replay vector)", async () => {
    const timestamp = String(NOW + MAX_CLOCK_SKEW_MS + 1);
    const signature = await sign(SECRET, timestamp, BODY);
    const result = await verifySignedRequest({
      secret: SECRET,
      timestampHeader: timestamp,
      signatureHeader: signature,
      rawBody: BODY,
      nowMs: NOW,
    });
    expect(result).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects missing headers", async () => {
    const result = await verifySignedRequest({
      secret: SECRET,
      timestampHeader: null,
      signatureHeader: null,
      rawBody: BODY,
      nowMs: NOW,
    });
    expect(result).toEqual({ ok: false, reason: "missing_headers" });
  });

  it("rejects malformed timestamps and signatures", async () => {
    const missingParts = await verifySignedRequest({
      secret: SECRET,
      timestampHeader: "not-a-number",
      signatureHeader: await sign(SECRET, "0", BODY),
      rawBody: BODY,
      nowMs: NOW,
    });
    expect(missingParts.reason).toBe("malformed_timestamp");

    const badHex = await verifySignedRequest({
      secret: SECRET,
      timestampHeader: String(NOW),
      signatureHeader: "zzzz",
      rawBody: BODY,
      nowMs: NOW,
    });
    expect(badHex.reason).toBe("malformed_signature");
  });

  it("binds the signature to the timestamp (canonical message)", async () => {
    // Same body signed at two timestamps must differ.
    const a = await sign(SECRET, String(NOW), BODY);
    const b = await sign(SECRET, String(NOW + 1), BODY);
    expect(a).not.toBe(b);
    expect(canonicalMessage("1", "x")).toBe("1.x");
  });
});

describe("constantTimeEqual", () => {
  it("compares equal-length bytes and rejects different lengths", () => {
    const a = new Uint8Array([1, 2, 3]);
    const b = new Uint8Array([1, 2, 3]);
    const c = new Uint8Array([1, 2, 4]);
    const d = new Uint8Array([1, 2]);
    expect(constantTimeEqual(a, b)).toBe(true);
    expect(constantTimeEqual(a, c)).toBe(false);
    expect(constantTimeEqual(a, d)).toBe(false);
  });
});

describe("header names", () => {
  it("are lowercase-safe for HTTP", () => {
    expect(SIGNATURE_HEADER).toBe(SIGNATURE_HEADER.toLowerCase());
    expect(TIMESTAMP_HEADER).toBe(TIMESTAMP_HEADER.toLowerCase());
  });
});
