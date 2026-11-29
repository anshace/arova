import { readFileSync, writeFileSync } from "node:fs";

// worker channel_retry: resolve the SMTP config for email channels
let w = readFileSync("src/worker/index.ts", "utf8");
w = w.replace(
  `      const botToken = channel.credentialLabel ? await vaultAuthorizationSafe(job.workspaceId, channel.credentialLabel) : undefined;
      const out = await deliverToChannel(channel, event, { botToken });`,
  `      const botToken = channel.kind === "telegram" && channel.credentialLabel ? await vaultAuthorizationSafe(job.workspaceId, channel.credentialLabel) : undefined;
      let smtpConfig;
      if (channel.kind === "email" && channel.credentialLabel) {
        try {
          const [credRow] = await db.select().from(credentials).where(and(eq(credentials.workspaceId, job.workspaceId), eq(credentials.label, channel.credentialLabel))).limit(1);
          smtpConfig = credRow ? JSON.parse(decryptSecret(credRow.envelope, process.env.CREDENTIAL_ENCRYPTION_KEY)) as import("@/lib/smtp.ts").SmtpConfig : undefined;
        } catch { smtpConfig = undefined; }
      }
      const out = await deliverToChannel(channel, event, { botToken, smtpConfig });`
);
w = w.replace(
  'import { agents, attentionItems, channelConnections, channels, digests, events, goals, jobs, modelUsage, routines, teams, triggers, watches, workerHeartbeats, workspaces as workspacesTable } from "@/db/schema";',
  'import { agents, attentionItems, channelConnections, channels, credentials, digests, events, goals, jobs, modelUsage, routines, teams, triggers, watches, workerHeartbeats, workspaces as workspacesTable } from "@/db/schema";'
);
writeFileSync("src/worker/index.ts", w);
console.log("worker retry email support");

// Channels UI: email fields
let g = readFileSync("src/app/page.tsx", "utf8");
g = g.replace(
  '<option value="webhook">Webhook · generic JSON</option><option value="slack">Slack · incoming webhook</option><option value="teams">Teams · incoming webhook</option><option value="telegram">Telegram · bot API</option>',
  '<option value="webhook">Webhook · generic JSON</option><option value="slack">Slack · incoming webhook</option><option value="teams">Teams · incoming webhook</option><option value="telegram">Telegram · bot API</option><option value="email">Email · SMTP out, webhook in</option>'
);
g = g.replace(
  `channelForm.kind === "telegram"
                ? <>`,
  `channelForm.kind === "telegram"
                ? <>
                  {null}`
);
g = g.replace(
  `<div className="field"><label htmlFor="ch-target">Chat id</label><input id="ch-target" placeholder="-1001234567890 or @channelname" value={channelForm.target} onChange={e => setChannelForm({ ...channelForm, target: e.target.value })} /><span className="hint">A numeric chat id or @channelname. Set the webhook secret to this channel's inbound token when you call setWebhook.</span></div>
                  <div className="field"><label htmlFor="ch-cred">Bot token (vault)</label><select id="ch-cred" value={channelForm.credentialLabel} onChange={e => setChannelForm({ ...channelForm, credentialLabel: e.target.value })}><option value="">Choose a vault credential…</option>{data.credentials.map(c => <option key={c.id} value={c.label}>{c.label}</option>)}</select><span className="hint">Seal the bot token in the vault first; the row stores only the label.</span></div>`,
  `<div className="field"><label htmlFor="ch-target">Chat id</label><input id="ch-target" placeholder="-1001234567890 or @channelname" value={channelForm.target} onChange={e => setChannelForm({ ...channelForm, target: e.target.value })} /><span className="hint">A numeric chat id or @channelname. Set the webhook secret to this channel's inbound token when you call setWebhook.</span></div>
                  <div className="field"><label htmlFor="ch-cred">Bot token (vault)</label><select id="ch-cred" value={channelForm.credentialLabel} onChange={e => setChannelForm({ ...channelForm, credentialLabel: e.target.value })}><option value="">Choose a vault credential…</option>{data.credentials.map(c => <option key={c.id} value={c.label}>{c.label}</option>)}</select><span className="hint">Seal the bot token in the vault first; the row stores only the label.</span></div>`
);
// add the email branch after the telegram ternary's alternative
g = g.replace(
  `: <div className="field"><label htmlFor="ch-target">Target URL</label><input id="ch-target" type="url" placeholder="https://hooks.slack.com/services/…" value={channelForm.target} onChange={e => setChannelForm({ ...channelForm, target: e.target.value })} /><span className="hint">https only, public address, no credentials in the URL. Slack and Teams incoming webhooks work as-is.</span></div>}`,
  `: channelForm.kind === "email"
                  ? <>
                    <div className="field"><label htmlFor="ch-target">Recipient</label><input id="ch-target" placeholder="owner@example.com" value={channelForm.target} onChange={e => setChannelForm({ ...channelForm, target: e.target.value })} /><span className="hint">The mailbox the digest and reports go to. Inbound briefs arrive at /api/channels/email-inbound from an inbound-parse provider, signed with this channel's inbound token, from a sender on the credential's allow-list.</span></div>
                    <div className="field"><label htmlFor="ch-cred">SMTP envelope (vault)</label><select id="ch-cred" value={channelForm.credentialLabel} onChange={e => setChannelForm({ ...channelForm, credentialLabel: e.target.value })}><option value="">Choose a vault credential…</option>{data.credentials.map(c => <option key={c.id} value={c.label}>{c.label}</option>)}</select><span className="hint">A JSON credential: {"{"} host, port, user, pass, fromAddress, implicitTls?, allowedSenders? {"}"}. Sealed in the vault; the row stores only the label.</span></div>
                  </>
                  : <div className="field"><label htmlFor="ch-target">Target URL</label><input id="ch-target" type="url" placeholder="https://hooks.slack.com/services/…" value={channelForm.target} onChange={e => setChannelForm({ ...channelForm, target: e.target.value })} /><span className="hint">https only, public address, no credentials in the URL. Slack and Teams incoming webhooks work as-is.</span></div>}`
);
// submit: pass credentialLabel for email too
g = g.replace(
  '...(channelForm.kind === "telegram" ? { credentialLabel: channelForm.credentialLabel } : {})',
  '...(channelForm.kind === "telegram" || channelForm.kind === "email" ? { credentialLabel: channelForm.credentialLabel } : {})'
);
writeFileSync(file, g);
console.log("email UI added");

// env docs
let e = readFileSync(".env.example", "utf8");
if (!e.includes("EMAIL_WEBHOOK")) {
  e += `
# ── Email adapter (spec 53) ───────────────────────────────────────────────────
# Inbound briefs arrive via a normalized inbound-parse webhook signed with the channel's
# inbound token (HMAC-SHA256 over the raw body in the x-arova-signature header). The SMTP
# envelope is a JSON credential in the vault, not env.
`;
  writeFileSync(".env.example", e);
}
console.log("env documented");
