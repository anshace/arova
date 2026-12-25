# Application request limits

These limits apply after each route's existing admission checks. They bound the bytes the application receives per request, not total memory or all traffic. Authorization, provider signatures, field validation, queue deduplication, and database limits remain separate checks.

| Requests with bodies | Application limit | Admission and payload |
| --- | --- | --- |
| `POST /api/board` | 2 MiB JSON | Existing origin, session, workspace consistency, per-workspace write rate and viewer restrictions precede body parsing. Allows text actions including a 12-seat roster with 4,000-character instructions per seat and JSON escapes; files are references, not raw bytes. |
| `POST, DELETE /api/push/subscribe` | 16 KiB JSON | Same-origin, workspace write role and context first. One endpoint (≤1,000 characters) plus two keys (≤500 each for registration). No separate per-route rate limiter. |
| Telegram channel ingress | 1 MiB JSON | Exact enabled credential first, then bounded update, chat/team/ID checks and deduplication. Text updates, not media attachments. Existing small well-formed non-text updates remain ignored. |
| Slack and normalized inbound email | 1 MiB JSON | Verify signatures against the original bytes. No JSON reserialization for signature checks. |
| Token-authenticated trigger, seat inbox and generic channel | 1 MiB | Token admission precedes parsing. Generic channel preserves JSON and form text support, cooldown and its synchronous result contract. |
| Upload / transcription | 41 MiB / 16 MiB multipart | Session/context, rate and media field/count limits; transcription is refused if not configured. |
| Workspace restore | 32 MiB JSON | Owner-only in required-sign-in mode; collection/reference constraints and transactional import. |
| Workspace selection | 4 KiB JSON | Requires a same-origin authenticated source session/context; accepts a workspace ID. |

Other API routes (sign-in start/callback, sign-out, health, readiness, cron, export, push public key, and read-only variants) do not parse an incoming body. The common text-envelope reader rejects excessive declared or actual bytes (413), invalid/mismatched lengths (400), and cancels oversized streams. Selectors and imports have their own bounded readers and response contracts.

**Deployment boundary.** The supplied Compose setup does not install an ingress proxy or configure a deployment-wide request body limit. Limits in these handlers do not control slow uploads, idle/overall timeouts, concurrent sockets, data already buffered by a proxy, or aggregate rate. Configure and verify those on the target ingress (including limits at least as large as the intended upload/restore allowance); browser write throttles are not a global network control.
