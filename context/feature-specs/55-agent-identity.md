# 55 — Per-seat agent identity (inboxes)

**Status: SHIPPED 2026-11-23 (route + reply job + UI; a live reply needs a model key — the honest
local notice is what gets stored without one).**

**Problem.** The Cue pattern — every agent carries its own identity (email, phone, computer) — had
no self-hosted analogue. In Arova, mail and automations could reach an *organisation* (channels,
triggers), never a *seat*.

**Scope shipped.**
- `agent_inboxes`: one inbox per seat (unique per agent), `token` = address = credential,
  `allowedSenders` defaulting to **nobody inbound** (the Hermes default), enable/pause.
- `POST /api/inbox/<token>`: normalized webhook payload (from/subject/text/messageId) → the
  message lands in the seat's own thread → a durable `inbox_message` job runs the **same reply
  path as chat** (`buildReply`), so the seat answers its own mail exactly as it answers the
  composer — including the honest local notice when no model key exists. Idempotent on Message-ID.
  A supplied nonempty `messageId` must fit the 200-unit channel-scoped queue key (157 UTF-16
  code units for a UUID inbox); invalid or overlong values return 400 instead of truncation.
  Absent/null IDs accept distinct deliveries and cannot deduplicate retries. New admissions
  persist the message, durable queue claim and inbound timestamp together; the job carries
  its internal message reference. The worker answers that exact user message with only its
  preceding thread context; an unavailable or legacy job without a binding refuses without
  guessing a newer turn. A possibly attempted reply is not automatically replayed.
- Board actions `createInbox`/`updateInbox`/`deleteInbox`; the seat dialog gains an Inbox panel
  (copyable webhook URL, allow-list editor, pause/delete).
- The inbox address is the token; the board renders the full URL because the workspace already
  holds channel tokens at the same trust level.

**Acceptance met.** 366-test gate green through the change; the route refuses disabled inboxes,
unknown tokens, and non-allowed senders; the reply path is the proven chat path (worker-driven);
drive coverage in the pass-final sweep.

**Honest boundary.** Email *transport* to the inbox still rides an inbound-parse provider pointed
at the webhook URL (spec 53's signing posture); no phone-number layer; replies are unary — a
seat's inbox reply does not stream to anyone (there is no open browser at the seat).
