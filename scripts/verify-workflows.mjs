#!/usr/bin/env node
/**
 * Proves the n8n Code nodes and convex/lib/hmac.ts actually speak the
 * same signing protocol, without running n8n.
 *
 * The script extracts the `jsCode` of the workflow Code nodes from the JSON
 * exports, executes it with stubs for the n8n Code-node globals ($env, $input,
 * `this.helpers`, built-in `require`), and asserts in both directions:
 *
 *   Convex signRequest  -> n8n "Verify HMAC signature" node  accepts
 *   tampered/expired    -> the node rejects
 *   n8n signer nodes    -> Convex verifySignedRequest        accepts
 *
 * Run standalone:  node scripts/verify-workflows.mjs   (or `npm run test:workflows`)
 * `npm test` also covers it: tests/workflows.test.ts spawns this file.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/** Parse one workflow export from n8n/workflows/. */
export function loadWorkflow(workflowFile) {
  return JSON.parse(
    readFileSync(path.join(here, "..", "n8n", "workflows", workflowFile), "utf8"),
  );
}

/** Read one Code node's jsCode out of a workflow export. */
export function loadCodeNode(workflowFile, nodeName) {
  const wf = loadWorkflow(workflowFile);
  const node = wf.nodes.find(
    (n) => n.name === nodeName && n.type === "n8n-nodes-base.code",
  );
  if (!node) {
    throw new Error(`Code node "${nodeName}" not found in ${workflowFile}`);
  }
  return node.parameters.jsCode;
}

/**
 * Execute a Code node's jsCode the way n8n's Code node does: as an async
 * function body with $env/$input in scope and `this.helpers` available.
 * `items` maps to $input.all()/first(); `binaryData` to the webhook's raw
 * body (binary property "data").
 */
export async function runCodeNode(workflowFile, nodeName, { env, items, binaryData }) {
  const jsCode = loadCodeNode(workflowFile, nodeName);
  const list = items.map((json) => ({
    json,
    binary: binaryData ? { data: { fileName: "data" } } : {},
  }));
  const $input = { first: () => list[0], all: () => list };
  const self = {
    helpers: {
      getBinaryDataBuffer: async () => Buffer.from(binaryData ?? "", "utf8"),
    },
  };
  const body = new Function("$env", "$input", "require", `return (async function () {\n${jsCode}\n}).call(this);`);
  return await body.call(self, env ?? {}, $input, require);
}

/**
 * All cross-boundary checks. `signRequest` / `verifySignedRequest` must come
 * from convex/lib/hmac.ts so the proof is about the real production code.
 */
export async function runWorkflowChecks({ signRequest, verifySignedRequest }) {
  const checks = [];
  const check = (name, fn) =>
    fn().then(
      (detail) => checks.push({ name, ok: true, detail: detail ?? "" }),
      (error) =>
        checks.push({
          name,
          ok: false,
          detail: error instanceof Error ? error.message : String(error),
        }),
    );

  const secret = "verify-workflows-shared-secret";
  const body = JSON.stringify({
    event: "loan_requested",
    loanId: "lo1234567890abcdefg",
    toolName: "Cordless drill",
    loanStatus: "pending",
    startDate: "2026-12-20",
    endDate: "2026-12-22",
    requesterClerkId: "user_ben",
    ownerClerkId: "user_anna",
  });

  const verifyNode = async (rawBody, timestamp, signature) =>
    (
      await runCodeNode("loan-events.json", "Verify HMAC signature", {
        env: { N8N_SHARED_SECRET: secret },
        items: [
          {
            headers: {
              "x-lendloop-timestamp": timestamp,
              "x-lendloop-signature": signature,
            },
          },
        ],
        binaryData: rawBody,
      })
    )[0].json;

  // 1. A signature produced by convex/lib/hmac.ts (what Convex sends to the
  //    webhook) must be accepted by the n8n verify node, which reads the body
  //    from the binary "data" property.
  await check("convex signature accepted by n8n verify node", async () => {
    const timestamp = String(Date.now());
    const signature = await signRequest(secret, timestamp, body);
    const out = await verifyNode(body, timestamp, signature);
    if (out.valid !== true || out.event?.loanId !== "lo1234567890abcdefg") {
      throw new Error(JSON.stringify(out));
    }
    return "valid, event parsed";
  });

  // 2. A body modified after signing must be rejected.
  await check("tampered body rejected by n8n verify node", async () => {
    const timestamp = String(Date.now());
    const signature = await signRequest(secret, timestamp, body);
    const tampered = body.replace("Cordless drill", "Angle grinder");
    const out = await verifyNode(tampered, timestamp, signature);
    if (out.valid !== false || out.reason !== "signature_mismatch") {
      throw new Error(JSON.stringify(out));
    }
    return `rejected (${out.reason})`;
  });

  // 3. A replayed (expired) request must be rejected.
  await check("expired timestamp rejected by n8n verify node", async () => {
    const timestamp = String(Date.now() - 10 * 60 * 1000);
    const signature = await signRequest(secret, timestamp, body);
    const out = await verifyNode(body, timestamp, signature);
    if (out.valid !== false || out.reason !== "expired") {
      throw new Error(JSON.stringify(out));
    }
    return `rejected (${out.reason})`;
  });

  // 4. The daily workflow's signed GET must verify on the Convex side
  //    (empty raw body for GET).
  await check("n8n signed GET accepted by convex verifySignedRequest", async () => {
    const [out] = await runCodeNode("daily-overdue-reminders.json", "Sign GET /api/overdue-loans", {
      env: { N8N_SHARED_SECRET: secret, LENDLOOP_CONVEX_URL: "https://test.convex.site/" },
      items: [{}],
    });
    const result = await verifySignedRequest({
      secret,
      timestampHeader: out.json.timestamp,
      signatureHeader: out.json.signature,
      rawBody: "",
      nowMs: Date.now(),
    });
    if (!result.ok) throw new Error(`rejected (${result.reason})`);
    if (out.json.url !== "https://test.convex.site/api/overdue-loans") {
      throw new Error(`unexpected url ${out.json.url}`);
    }
    return "accepted";
  });

  // 5. The write-back body the daily workflow signs must survive untouched to
  //    Convex: verify exactly the string the raw-body HTTP node will send.
  await check("n8n write-back signature accepted by Convex", async () => {
    const [out] = await runCodeNode("daily-overdue-reminders.json", "Sign write-back per loan", {
      env: { N8N_SHARED_SECRET: secret, LENDLOOP_CONVEX_URL: "http://host.docker.internal:3211" },
      items: [
        {
          loanId: "lo1234567890abcdefg",
          reminderDate: "2026-12-17",
          endDate: "2026-12-10",
          toolName: "Cordless drill",
          requesterClerkId: "user_ben",
          notified: true,
        },
      ],
    });
    const result = await verifySignedRequest({
      secret,
      timestampHeader: out.json.timestamp,
      signatureHeader: out.json.signature,
      rawBody: out.json.body,
      nowMs: Date.now(),
    });
    if (!result.ok) throw new Error(`rejected (${result.reason})`);
    if (!out.json.body.includes('"delivered":true')) {
      throw new Error("delivered flag not derived from the mock send step");
    }
    return "accepted";
  });

  // 6. The error workflow's failure report must verify on the Convex side.
  await check("error-handler report signature accepted by Convex", async () => {
    const [out] = await runCodeNode("error-handler.json", "Build failure report", {
      env: { N8N_SHARED_SECRET: secret, LENDLOOP_CONVEX_URL: "https://test.convex.site" },
      items: [
        {
          workflow: { name: "LendLoop — daily overdue reminders" },
          execution: { customData: { loan: { loanId: "lo1234567890abcdefg" } } },
          message: "HTTP request failed",
        },
      ],
    });
    const result = await verifySignedRequest({
      secret,
      timestampHeader: out.json.timestamp,
      signatureHeader: out.json.signature,
      rawBody: out.json.body,
      nowMs: Date.now(),
    });
    if (!result.ok) throw new Error(`rejected (${result.reason})`);
    return "accepted";
  });

  // 7. Regression: the rejecting responder must actually answer 401. On
  //    n8n 1.x (verified on 1.123) Respond to Webhook reads the status from
  //    parameters.options.responseCode — a top-level "responseCode" is
  //    silently ignored and the node replies 200 to rejected calls.
  await check("rejecting webhook responder sets options.responseCode = 401", async () => {
    const wf = loadWorkflow("loan-events.json");
    const deny = wf.nodes.find((n) => n.name === "401 rejected");
    if (!deny || deny.type !== "n8n-nodes-base.respondToWebhook") {
      throw new Error("node \"401 rejected\" (respondToWebhook) not found");
    }
    if (deny.parameters?.responseCode !== undefined) {
      throw new Error(
        'responseCode sits at parameters top level — n8n ignores it and answers 200',
      );
    }
    if (deny.parameters?.options?.responseCode !== 401) {
      throw new Error(
        `options.responseCode is ${JSON.stringify(deny.parameters?.options?.responseCode)}, expected 401`,
      );
    }
    return "options.responseCode = 401";
  });

  // 8. Regression: the daily workflow must be runnable by hand — a
  //    Manual Trigger node wired into the signed-GET step.
  await check("daily reminder workflow has a manual trigger", async () => {
    const wf = loadWorkflow("daily-overdue-reminders.json");
    const manual = wf.nodes.find((n) => n.type === "n8n-nodes-base.manualTrigger");
    if (!manual) throw new Error("no n8n-nodes-base.manualTrigger node");
    const targets = (wf.connections?.[manual.name]?.main ?? [])
      .flat()
      .map((c) => c.node);
    if (!targets.includes("Sign GET /api/overdue-loans")) {
      throw new Error(
        `Manual Trigger connects to [${targets.join(", ")}], expected "Sign GET /api/overdue-loans"`,
      );
    }
    return "Manual Trigger → Sign GET /api/overdue-loans";
  });

  // 9. Regression: every POST httpRequest node must send the signed
  //    string through n8n's raw-body parameters (sendBody + contentType:"raw"
  //    + rawContentType + body). `specifyBody` is not a valid httpRequest
  //    parameter, so n8n 1.123 fell back to its default body handling and
  //    re-serialized the payload — the bytes on the wire no longer matched
  //    what the signer node hashed, and Convex answered 401 signature_mismatch.
  await check("every POST httpRequest node uses the raw-body parameters", async () => {
    const files = ["daily-overdue-reminders.json", "error-handler.json", "loan-events.json"];
    const required = {
      sendBody: true,
      contentType: "raw",
      rawContentType: "application/json",
      body: "={{ $json.body }}",
    };
    let posts = 0;
    for (const file of files) {
      const wf = loadWorkflow(file);
      for (const node of wf.nodes) {
        if (node.type !== "n8n-nodes-base.httpRequest") continue;
        if (node.parameters?.method !== "POST") continue;
        posts += 1;
        const p = node.parameters;
        for (const [key, value] of Object.entries(required)) {
          if (p[key] !== value) {
            throw new Error(
              `${file} "${node.name}": ${key} is ${JSON.stringify(p[key])}, expected ${JSON.stringify(value)}`,
            );
          }
        }
        for (const banned of ["specifyBody", "jsonBody"]) {
          if (p[banned] !== undefined) {
            throw new Error(`${file} "${node.name}": stale parameter ${banned} present`);
          }
        }
        if (p.options?.body !== undefined) {
          throw new Error(
            `${file} "${node.name}": options.body present — remove it (bodyContentType is not the raw-body path)`,
          );
        }
        const headers = (p.headerParameters?.parameters ?? []).map((h) => h.name);
        for (const h of ["x-lendloop-timestamp", "x-lendloop-signature"]) {
          if (!headers.includes(h)) {
            throw new Error(`${file} "${node.name}": header ${h} missing`);
          }
        }
      }
    }
    if (posts === 0) throw new Error("no POST httpRequest nodes found in any workflow");
    return `${posts} POST node(s) use sendBody/contentType:raw/rawContentType/body`;
  });

  return checks;
}

// Standalone mode: pull the real HMAC implementation in and run everything.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { signRequest, verifySignedRequest } = await import(
    path.join(here, "..", "convex", "lib", "hmac.ts")
  );
  const checks = await runWorkflowChecks({ signRequest, verifySignedRequest });
  let failed = 0;
  for (const { name, ok, detail } of checks) {
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
    if (!ok) failed += 1;
  }
  console.log(failed === 0 ? `verify-workflows: ${checks.length}/${checks.length} checks passed` : `verify-workflows: ${failed} check(s) FAILED`);
  process.exit(failed === 0 ? 0 : 1);
}
