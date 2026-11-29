# 53 — Email adapter (completes spec 49's deferral)

**Status: SHIPPED 2026-11-23 (dependency-free SMTP client tested against a scripted server;
webhook ingress with HMAC + sender allow-list; drive with a real mailbox needs credentials).**

**Problem.** Spec 49 deferred email because honest inbound "needs a dependency". Both halves turn
out to be buildable without one: outbound is a line protocol (SMTP), inbound is a webhook shape.

**Scope shipped.**
- **Outbound** — `src/lib/smtp.ts`: a dependency-free SMTP client (greeting → EHLO → AUTH LOGIN →
  MAIL → RCPT → DATA → QUIT, plaintext or implicit TLS on 465), bounded timeouts, dot-stuffing,
  header flattening (a CRLF in a subject cannot inject a header), every refusal naming its
  exchange. 5 tests pin the conversation, the refusals and the hostile-header/dot-stuff rules.
- The `email` channel kind: the target is the recipient mailbox; the **SMTP envelope (host, port,
  user, pass, fromAddress, implicitTls) is one JSON credential in the vault** — the row stores
  only its label. Delivery maps onto the channel contract; failures ride the same durable
  `channel_retry` path (worker resolves the envelope from the vault per attempt).
- **Inbound** — `/api/channels/email-inbound`: a normalized inbound-parse webhook (the shape
  SendGrid Inbound Parse / Mailgun routes / Postmark all post), HMAC-verified with the channel's
  inbound token, sender allow-list from the same vault credential (the Hermes bar: authorization
  + authentication by default), and the email becomes the same durable `trigger_brief` job the
  other doors use, idempotent on Message-ID.
- Integrations › Channels carries the email fields; `.env.example` documents the signing header.

**Acceptance met.** The client walks the real conversation against a scripted server (mock
records MAIL payload with headers); a 550 refusal names the exchange; invalid recipients refuse
before any network; a newline cannot inject a header; a lone dot line is stuffed. 365/365 tests.

**Honest boundary.** No MIME attachments inbound (text bodies only); no DKIM/SPF checks in-route —
the signature + allow-list is the boundary, and a provider webhook is expected to have done the
MX work. A live round-trip needs a real mailbox + provider.
