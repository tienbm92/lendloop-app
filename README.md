# LendLoop

**Borrow what you need. Lend what you don't.** A small web app for a
neighborhood tool-lending board: members list tools they are willing to lend,
neighbors request them for a date window, the owner approves, and automations
(notifications + overdue reminders) run in the background.

## Stack

| Piece | Choice | Why (short) |
|-------|--------|-------------|
| Frontend | Next.js (App Router) + TypeScript strict | one framework for pages + routing; strict types catch the data-shape mistakes that matter |
| Auth | Clerk | sign-in, session, and JWT issuance without owning a user table; `users` rows store only profile + role |
| Data + backend logic | Convex | queries/mutations/actions are the app's real API; business rules run next to the data they protect |
| Automation | n8n (self-hosted via Docker) | visible, editable workflow steps instead of an invisible cron worker |

## Architecture

```
 Browser ──► Next.js (pages/components, client)
   │  Clerk session JWT ──► Clerk (auth)
   └─► ConvexReactClient ──► Convex functions
                              • users / tools / loans  (rules + roles, server-side)
                              • automation.ts          (dispatch to n8n, event log)
                              • http.ts                (endpoints n8n calls back)
                                     ▲ HMAC webhook            │ HMAC-signed POST
                                     │                         ▼
                                  n8n workflows (loan events, daily reminders, error handler)
```

- **Writes** go through Convex mutations only — every permission and business
  rule (below) lives there, so a hand-crafted client request cannot skip them.
- **Automation dispatch** is fire-and-forget: each loan mutation schedules
  `automation.dispatchLoanEvent` (bounded retries). Outcomes land in the
  `automationEvents` table; n8n writes reminders and failures back through
  HMAC-authenticated HTTP endpoints.

## Security & data-minimization decisions

1. **Roles are server state.** `users.role` ("user" | "admin") is read from
   the database inside every function; the client never sends a role. The
   Clerk JWT template "convex" gives `ctx.auth.getUserIdentity()` the subject,
   and only that subject is used to look the user up. `convex/auth.config.ts`
   is what makes Convex accept that template at all: it pins the allowed
   issuer domain (`CLERK_JWT_ISSUER_DOMAIN`, set as a Convex env var) and the
   `applicationID` "convex".
2. **Granting admin is an internal mutation.** `convex/admin.ts` exports
   `grantAdmin` as an `internalMutation` — not routable from the browser. You
   run it from the Convex dashboard / CLI, which act as the deployment owner.
3. **The public board leaks nothing.** `tools.listAvailablePublic` is the only
   unauthenticated function and returns `{ name, category }` — no ids, owners,
   descriptions, or counts. Everything else requires a valid session.
4. **Machine-to-machine auth: HMAC-SHA256 over the raw body.** Both directions
   (`Convex → n8n` and `n8n → Convex HTTP endpoints`) sign
   `${timestamp}.${rawBody}` and send `x-lendloop-timestamp` /
   `x-lendloop-signature`. Receivers verify with a 5-minute replay window and
   a constant-time comparison (`convex/lib/hmac.ts`; the n8n Code nodes mirror
   it with Node's `crypto` module — `npm run test:workflows` proves the two
   implementations agree in both directions). The secret exists only in Convex
   env vars and the n8n container environment — never in code or exported
   JSON. The workflows read it from the environment rather than from an n8n
   credential because Code nodes, which do the signing, cannot read
   credentials.
5. **Idempotent automations.** Reminder write-backs key on
   `${loanId}:${kind}:${date}`; n8n retrying a run updates one row instead of
   duplicating history. The same-day guarantee also holds *before* sending:
   `/api/overdue-loans` omits loans whose reminder for that date is already
   recorded as `delivered`, so a re-run cannot notify a borrower twice.
   Outbound dispatch retries at most 3 times and records `delivered` /
   `failed` / `skipped` — no silent loss.
6. **Data minimization in payloads.** Webhook payloads carry only ids needed
   to route a notification (`toolName`, dates, two Clerk ids) — no contact
   details, no descriptions. The daily reminder list carries the same minimum.
7. **Ownership is checked server-side.** Edits, approvals, declines, and
   removals compare the caller's user row id against the stored `ownerId` —
   never against anything the client claims.

## Business rules (enforced in Convex)

- You cannot borrow your own tool.
- Loan windows are real calendar dates; the pick-up date cannot be in the past
  and the return date cannot precede it.
- A loan cannot be approved when it overlaps an already-approved loan of the
  same tool (checked again at approval time, not only at request time).
- Only `pending → approved | declined` and `approved → returned` transitions
  are legal; each loan has exactly one legal owner action at any moment.
- Owners cannot delete a listing while it is on loan.
- Admins can remove any listing, view every loan, and mark a member
  "Trusted Lender".

## Local setup

Prerequisites: Node 20+ (22/24 fine), Docker, a free Clerk account, a free
Convex account. No production deploy steps here — see
`docs/production-notes.md`.

### 1. Clerk

1. Create a dev application at https://dashboard.clerk.com.
2. **Sessions → JWT templates → Add new template →** pick the **Convex**
   preset and keep the name `convex` (leave the default claim mapping; `sub` must be the Clerk user id). Note
   the template's **issuer domain** (e.g. `https://your-app-123.clerk.accounts.dev`)
   — it goes into the Convex env var `CLERK_JWT_ISSUER_DOMAIN` in step 2.
3. Copy the publishable key (`pk_test_…`) and secret key (`sk_test_…`).

### 2. Convex

```bash
npm install
npx convex dev        # logs in, creates/selects a project, syncs functions,
                      # keeps convex/_generated up to date
```

Then in the same terminal flow, configure env vars for the functions:

```bash
# The Clerk domain from step 1 (its "issuer" — shown in the JWT template,
# e.g. https://your-app-123.clerk.accounts.dev). Without this,
# convex/auth.config.ts has no issuer to accept and every signed-in call fails.
npx convex env set CLERK_JWT_ISSUER_DOMAIN https://your-app-123.clerk.accounts.dev
npx convex env set N8N_LOAN_WEBHOOK_URL http://localhost:5678/webhook/lendloop-loan-events
npx convex env set N8N_SHARED_SECRET "$(openssl rand -hex 32)"
```

(If you skip these, the app still works; automation events are recorded as
`skipped`, which is visible in the UI instead of failing silently.)

### 3. Next.js

Create `.env.local` (never commit it):

```bash
cp .env.example .env.local   # then paste your real keys
```

```bash
npm run dev
```

### 4. Granting the first admin

Sign in to the app once (so your user row exists), find your Clerk user id in
the Clerk dashboard, then:

```bash
npx convex run admin:grantAdmin '{"clerkId": "user_2abc…", "admin": true}'
```

This works because the Convex CLI/dashboard runs with deployment-owner
privileges; `grantAdmin` itself is an `internalMutation`, so no browser can
call it.

### 5. n8n

Two address rules to get right:

- Convex serves its HTTP actions (`convex/http.ts`, what n8n calls back) on
  the **`.convex.site`** host — not the `.convex.cloud` client URL. A local
  `npx convex dev` deployment exposes them at `http://localhost:3211`
  (3210 is the client API). `docker-compose.yml` defaults
  `LENDLOOP_CONVEX_URL` to `http://host.docker.internal:3211` so the
  container reaches the dev deployment on your machine.
- A **cloud** Convex deployment cannot call back into n8n on `localhost`.
  Either test with a local deployment (`npx convex dev`, which is what the
  `N8N_LOAN_WEBHOOK_URL=http://localhost:5678/…` above works against) or
  expose n8n with a tunnel (ngrok, cloudflared) and set the public URL.

```bash
export N8N_SHARED_SECRET=<the same value you set in Convex env>
# local dev against `npx convex dev`: leave the compose default
# (http://host.docker.internal:3211). For a cloud deployment:
export LENDLOOP_CONVEX_URL=https://<your-deployment>.convex.site
docker compose up -d
```

Open http://localhost:5678, create an owner account, then import the three
files from `n8n/workflows/`:

- `loan-events.json` — receives loan events on webhook path
  `/webhook/lendloop-loan-events`, verifies the HMAC (raw body comes from the
  webhook's binary `data` property), "notifies" (mock log).
- `daily-overdue-reminders.json` — 08:00 schedule: signed GET for overdue
  loans, mock reminder send, signed write-back to Convex. It also carries a
  **Manual Trigger** node feeding the same pipeline, so the reminder run can be
  triggered on demand (see "Running the daily reminders by hand" below).
- `error-handler.json` — wired as the **Error Workflow** of the two above
  (workflow settings → Error Workflow → "LendLoop — error handler"); reports
  failures back to Convex.

Activate both business workflows. **Do not (and in fact you cannot) activate
`error-handler.json`** — it has no trigger of its own; n8n runs it
automatically on behalf of the workflows that reference it as their Error
Workflow.

### Running the daily reminders by hand

Waiting until 08:00 to test the reminder pipeline is impractical, so the
workflow has a Manual Trigger node wired into the same "Sign GET
/api/overdue-loans" step. Two ways to run it now:

- **Editor:** open `LendLoop — daily overdue reminders` in n8n and click
  **Execute workflow**. The manual path fires immediately — no activation
  needed for a test run.
- **CLI (from the container):**

  ```bash
  docker compose exec n8n n8n execute --id lendloop-daily-reminders
  ```

Both exercise the identical pipeline (signed GET → mock notify → signed
write-back), and re-running on the same day is safe: `/api/overdue-loans`
skips loans whose reminder for today is already `delivered`.

Secrets are read from container environment
variables (`$env.N8N_SHARED_SECRET`), so the exported JSON contains none.
The Code nodes use `require("crypto")`, enabled by `NODE_FUNCTION_ALLOW_BUILTIN`
in `docker-compose.yml`.

## Reliability — where failures show up

Being precise about what is observable where, so nobody hunts in the wrong
place when an automation misbehaves:

- **Convex → n8n dispatch failures** (n8n down, bad URL, non-2xx): recorded
  in Convex. `automationEvents` gets a `failed` (or `skipped`, when the
  webhook env vars are unset) row after ≤3 attempts, surfaced per-loan in the
  UI activity line. This is durable app state — the source of truth.
- **Failures inside an n8n workflow** (a step throws mid-run): visible in
  n8n's **Executions** list, which stays the best place to inspect them. The
  error workflow then POSTs a `delivery_error` event to Convex **only if it
  can extract a `loanId`** from the failed payload; errors it cannot
  attribute to a loan are only logged inside n8n, not mirrored to Convex.
- **n8n → Convex request rejections** (bad signature, replay window): the
  HTTP endpoint answers 401; the n8n step fails and shows up as above.
  Nothing is stored about the rejection in Convex by design (an unverified
  caller cannot write).
- **Reminder re-runs**: same-day repeats are prevented at the data layer
  (the overdue endpoint skips loans whose reminder is already `delivered`),
  and write-backs are idempotent per loan + date, so retries never duplicate.

### Environment variables

| Variable | Where | Meaning |
|----------|-------|---------|
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | `.env.local` (Next) | Clerk publishable key |
| `CLERK_SECRET_KEY` | `.env.local` (Next) | Clerk server secret |
| `NEXT_PUBLIC_CONVEX_URL` | `.env.local` (Next) | Convex deployment URL (client API, `.convex.cloud`) |
| `CONVEX_DEPLOY_KEY` | `.env.local` (CLI) | project/deploy config |
| `CLERK_JWT_ISSUER_DOMAIN` | Convex env | Clerk issuer accepted by `convex/auth.config.ts` |
| `N8N_SHARED_SECRET` | Convex env + n8n container | HMAC key, both directions |
| `N8N_LOAN_WEBHOOK_URL` | Convex env | n8n receiver for loan events |
| `LENDLOOP_CONVEX_URL` | n8n container | Convex **HTTP actions** URL n8n calls back — `*.convex.site` (or `http://host.docker.internal:3211` for local dev) |
| `N8N_ENCRYPTION_KEY` | n8n container | n8n's own credential-store key |

## Verification

```bash
npm run typecheck   # tsc --noEmit
npm run lint        # eslint .
npm test            # vitest + convex-test: 58 tests (incl. the workflow check below)
npm run test:workflows  # runs the n8n Code nodes against convex/lib/hmac.ts
npm run build       # production build of the Next app
docker compose config --quiet
```

## Repo layout

```
app/                 Next.js App Router pages (public board, dashboard, admin)
components/          client components shared across pages
lib/                 client-side helpers (Convex client, labels, time, useCall)
convex/              backend: schema, functions, HTTP endpoints, HMAC lib
n8n/workflows/       importable workflow exports (no secrets inside)
scripts/             verify-workflows.mjs — HMAC contract check between the
                     n8n Code nodes and convex/lib/hmac.ts
tests/               vitest + convex-test suites
docker-compose.yml   self-hosted n8n
docs/                production-notes.md
```
