/**
 * HMAC-SHA256 request signing shared by both directions of the
 * Convex <-> n8n integration.
 *
 * Signed message format: `${timestamp}.${rawBody}` where `timestamp` is
 * the sender's epoch-milliseconds as a decimal string. The receiver
 * recomputes the HMAC over the *raw* body bytes (never a re-serialized
 * object, which would not survive key-order and whitespace differences)
 * and checks:
 *   1. the timestamp is within the replay window of the receiver's clock;
 *   2. the signature matches under a constant-time comparison.
 *
 * Uses the Web Crypto API (`crypto.subtle`), which is available both in
 * Convex actions and in Node 20+ (where our unit tests run).
 */

const encoder = new TextEncoder();

export const SIGNATURE_HEADER = "x-lendloop-signature";
export const TIMESTAMP_HEADER = "x-lendloop-timestamp";
/** Accept timestamps up to this far from the receiver's clock (5 minutes). */
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function canonicalMessage(timestamp: string, rawBody: string): string {
  return `${timestamp}.${rawBody}`;
}

async function hmacSha256(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return new Uint8Array(signature);
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!/^([0-9a-fA-F]{2})+$/.test(hex) || hex.length % 2 !== 0) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Compare two byte arrays without leaking their contents through timing.
 * The length check short-circuits, but HMAC-SHA-256 output length is fixed,
 * so that does not reveal anything an attacker can use.
 */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/** Produce the hex signature for a request body. */
export async function signRequest(
  secret: string,
  timestamp: string,
  rawBody: string,
): Promise<string> {
  return toHex(await hmacSha256(secret, canonicalMessage(timestamp, rawBody)));
}

export type VerificationFailure =
  | "missing_headers"
  | "malformed_signature"
  | "malformed_timestamp"
  | "expired"
  | "signature_mismatch";

export interface VerificationResult {
  ok: boolean;
  reason: VerificationFailure | null;
}

/**
 * Verify an incoming signed request. `rawBody` must be the exact bytes the
 * sender signed, decoded as UTF-8 text.
 */
export async function verifySignedRequest(opts: {
  secret: string;
  timestampHeader: string | null;
  signatureHeader: string | null;
  rawBody: string;
  nowMs: number;
}): Promise<VerificationResult> {
  const { secret, timestampHeader, signatureHeader, rawBody, nowMs } = opts;
  if (timestampHeader === null || signatureHeader === null) {
    return { ok: false, reason: "missing_headers" };
  }
  const timestamp = Number.parseInt(timestampHeader, 10);
  if (!Number.isFinite(timestamp) || String(timestamp) !== timestampHeader) {
    return { ok: false, reason: "malformed_timestamp" };
  }
  if (Math.abs(nowMs - timestamp) > MAX_CLOCK_SKEW_MS) {
    return { ok: false, reason: "expired" };
  }
  const provided = hexToBytes(signatureHeader);
  if (provided === null) {
    return { ok: false, reason: "malformed_signature" };
  }
  const expected = await hmacSha256(secret, canonicalMessage(timestampHeader, rawBody));
  if (!constantTimeEqual(expected, provided)) {
    return { ok: false, reason: "signature_mismatch" };
  }
  return { ok: true, reason: null };
}
