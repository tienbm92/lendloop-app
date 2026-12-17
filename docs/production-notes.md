# Production notes

What changes when LendLoop stops being a local demo. Deliberately excluded
from the README so the dev flow stays short.

## Clerk

- Move to a **production application**; `pk_live_…` / live `sk_test→sk_live`
  keys replace the dev ones in the deployment environment.
- Keep the JWT template named `convex` identical between environments, or
  every Convex function starts rejecting sessions.
- Configure domains, email providers, and MFA policy per the org's rules; the
  default dev app settings are not production-grade.

## Convex

- Deploy with `npx convex deploy` (production deployment, separate from dev).
  Functions and schema are the same code; data is not shared with dev.
- Set `CLERK_JWT_ISSUER_DOMAIN` (production Clerk issuer), plus
  `N8N_SHARED_SECRET` / `N8N_LOAN_WEBHOOK_URL`, on the **production**
  deployment (`npx convex env set --prod`). `N8N_LOAN_WEBHOOK_URL` must be
  publicly reachable — a cloud Convex deployment cannot call `localhost`;
  host n8n behind a domain with TLS. Rotate the HMAC secret by running both
  values during a cutover window if ever needed (verifier accepts one secret;
  a rotation would be a two-step deploy). The workflows' `LENDLOOP_CONVEX_URL`
  must point at the **`.convex.site`** host (HTTP actions), not the
  `.convex.cloud` client URL.
- Turn on scheduled-function monitoring and alerting (e.g. a Convex function
  alert) — the dispatch retries are bounded on purpose, so permanent failures
  must page someone rather than pile up.
- Backups/export schedule for `users`, `tools`, `loans`, `automationEvents`.

## n8n

- `docker-compose.yml` already pins one exact image tag; review-and-bump it
  deliberately (workflow exports are written for that Code/HTTP node
  generation). Mount TLS: run behind a reverse proxy (Caddy/nginx) with real
  certificates, set
  `N8N_HOST`, `N8N_PROTOCOL=https`, `WEBHOOK_URL` to the public HTTPS URL, and
  flip `N8N_SECURE_COOKIE=true`.
- Protect the n8n UI: it becomes an entry point for anyone who can edit
  workflows; SSO/2FA on the owner account and network-level restriction
  (VPN or IP allowlist) are both reasonable.
- The "mock" notification steps in `loan-events.json` /
  `daily-overdue-reminders.json` are where real delivery (email/SMS/push
  provider of choice) plugs in; the workflow shapes, signing, retries, and
  write-backs are already production-shaped.
- Database: switch n8n from SQLite to Postgres if execution volume grows.

## Webhook payload privacy

- The event payload contains Clerk user ids and tool names. If notifications
  move to a third-party provider, audit what that provider stores; the current
  design intentionally excludes emails/phone numbers so they cannot leak from
  the automation channel.

## Things intentionally NOT built for v1

- No rate limiting beyond Clerk/Convex defaults on the HTTP endpoints — the
  HMAC gate rejects unsigned requests, but a leaked secret allows an
  outsider to write reminder/failure log rows. Mitigation path: dual-secret
  rotation support in `guard()` if this ever matters.
- No soft-delete/restore for listings; closed loans are the audit trail plus
  `automationEvents`.
- No push notifications or email — "mock" steps by design so the demo needs no
  provider account; they are the intended extension points.
- The public board is not SEO-rendered server-side; it is a client query. If
  the board becomes marketing-facing, switch `app/page.tsx` to a server
  component using `useConvex` + `convexQuery` from `convex/nextjs`.

## Monitoring checklist after launch

1. `automationEvents` with `status=failed` in the last day → who is broken:
   n8n down, secret mismatch, or clock drift (>5 min skew fails verification).
2. n8n execution log for both workflows (error workflow should be rare; if it
   runs twice a day for the same loan, fix the underlying step).
3. Convex function errors for `loans.*` — user-facing validation rejections
   are normal (they render as inline messages), unexpected exceptions are not.
