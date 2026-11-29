# 56 — Mobile push surface (PWA)

**Status: SHIPPED 2026-11-23 (Web Push via `web-push` + VAPID env; triggers: pending approvals
and urgent attention; live delivery needs the keys + a subscribed browser).**

**Problem.** Orca's strongest surface is approving from your phone; Duet messages you first.
Arova's approvals and urgent attention lived only in the board, behind an open tab.

**Scope shipped.**
- `pushSubscriptions` table (unique per endpoint, workspace-scoped) + `POST /api/push/subscribe`
  (upsert) + `DELETE` + `GET /api/push/vapid` (refuses with the exact env when unconfigured).
- `src/lib/push.ts`: Web Push over the `web-push` package, VAPID keys from env
  (`PUSH_VAPID_PUBLIC_KEY` / `_PRIVATE_KEY` / `_SUBJECT`), gone subscriptions (404/410) deleted
  not retried. **The payload is public surface — a title, a sentence, a link — never message
  bodies.** The board is where content lives.
- Triggers: a pending **approval** pushes on creation (chat path) and **urgent attention** pushes
  from the worker (watch failure ladder's final step / pause).
- PWA: `manifest.webmanifest` + SVG icon + a **deliberately non-caching service worker**
  (`public/sw.js`: push + notificationclick only, **no fetch handler** — this app must never serve
  a cached build; the 2026-10 kill switch exists because one did). The worker registers only when
  the server has VAPID keys; Settings › Workspace carries the enable button.

**Acceptance met.** 367-test gate green (the Claude `allowed-tools` mapping test rides the same
pass); `/api/push/vapid` refusal names the exact env; the subscription route validates and
workspace-scopes; the service worker contains no fetch handler by construction.

**Honest boundary.** No per-seat push routing (workspace-wide); no iOS PWA install ceremony
documented; a live delivery needs VAPID keys + a subscribed browser.
