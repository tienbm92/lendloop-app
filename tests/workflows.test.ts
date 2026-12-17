import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Run scripts/verify-workflows.mjs as the plain Node process it ships
 * with: it loads the n8n Code nodes out of the workflow JSON exports and
 * proves, in both directions, that the node scripts and convex/lib/hmac.ts
 * agree on the HMAC contract (accepted signature, tampered body rejected,
 * expired rejected, n8n-signed requests accepted by Convex).
 */
describe("n8n workflow code nodes ↔ convex/lib/hmac.ts", () => {
  it("all cross-boundary signature checks pass", () => {
    const script = path.join(
      fileURLToPath(new URL(".", import.meta.url)),
      "..",
      "scripts",
      "verify-workflows.mjs",
    );
    const output = execFileSync(process.execPath, [script], {
      encoding: "utf8",
    });
    const lines = output.trim().split("\n");
    expect(lines.some((line) => line.startsWith("FAIL"))).toBe(false);
    // Accept any check count, but only "N/N passed" (no failures).
    expect(lines.at(-1)).toMatch(/verify-workflows: (\d+)\/\1 checks passed/);
  });
});
