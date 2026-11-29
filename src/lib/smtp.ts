/**
 * Spec 53 — the email adapter's transport: a minimal SMTP client with no dependencies.
 * SMTP is a line protocol; what this needs is greeting → EHLO → AUTH LOGIN → MAIL → RCPT → DATA
 * → QUIT, over plaintext or implicit TLS (port 465). Everything here is bounded by timeouts and
 * refuses honestly: a reply outside the expected code is an error naming the exchange.
 */

import { createConnection, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";

export type SmtpConfig = { host: string; port: number; user?: string; pass?: string; fromAddress: string; implicitTls?: boolean };
export type Mail = { to: string; subject: string; text: string };
export type SmtpResult = { ok: boolean; detail: string };

const CRLF = "\r\n";

/** One line of the conversation: read until CRLF (a multiline reply ends `NNN ` with a space). */
function readReply(socket: Socket, timeoutMs: number): Promise<{ code: number; text: string }> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => { cleanup(); reject(new Error("The SMTP server stopped answering.")); }, timeoutMs);
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      // A complete reply ends with "NNN " on the last line; "NNN-" means more lines follow.
      // The first reply of the session starts at buffer position zero, so `^` counts too.
      if (/(^|\r\n)\d{3} [^\r\n]*\r\n$/.test(buffer)) {
        const code = Number(buffer.slice(0, 3));
        cleanup();
        resolve({ code, text: buffer.replace(/\d{3}[ -]/g, "").trim() });
      }
    };
    const onError = (error: Error) => { cleanup(); reject(error); };
    const cleanup = () => { clearTimeout(timer); socket.off("data", onData); socket.off("error", onError); };
    socket.on("data", onData);
    socket.on("error", onError);
  });
}

function sendLine(socket: Socket, line: string): void {
  socket.write(line + CRLF);
}

/** The message a person can read in any mail client — headers, plain text, no MIME gymnastics. */
export function buildMessage(config: SmtpConfig, mail: Mail): string {
  const from = config.fromAddress;
  const subject = mail.subject.replace(/[\r\n]+/g, " ").slice(0, 200);
  const body = mail.text.replace(/\r?\n\.\r?\n/g, "\r\n..\r\n").slice(0, 100_000);
  return [
    `From: Arova <${from}>`,
    `To: <${mail.to}>`,
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="utf-8"',
    "",
    body,
  ].join(CRLF);
}

export async function sendMail(config: SmtpConfig, mail: Mail, deps: { connectImpl?: typeof createConnection; timeoutMs?: number } = {}): Promise<SmtpResult> {
  if (!/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(mail.to)) return { ok: false, detail: "The recipient is not a valid email address." };
  const timeoutMs = deps.timeoutMs ?? 10_000;
  const connect = deps.connectImpl ?? createConnection;
  const socket = config.implicitTls || config.port === 465
    ? tlsConnect({ host: config.host, port: config.port, servername: config.host })
    : connect({ host: config.host, port: config.port });
  try {
    // The greeting listener is attached before the connect wait: a fast mock (or server) may
    // write its 220 the moment the TCP connection opens, and data emitted with no listener is lost.
    const greeting = readReply(socket, timeoutMs);
    await new Promise<void>((resolve, reject) => {
      socket.once(config.implicitTls || config.port === 465 ? "secureConnect" : "connect", () => resolve());
      socket.once("error", reject);
      setTimeout(() => reject(new Error(`SMTP connect to ${config.host}:${config.port} timed out.`)), timeoutMs);
    });
    const step = async (line: string | null, expect: number[], what: string): Promise<void> => {
      if (line !== null) sendLine(socket, line);
      const reply = await readReply(socket, timeoutMs);
      if (!expect.includes(reply.code)) throw new Error(`${what} refused with ${reply.code}: ${reply.text.slice(0, 120)}`);
    };
    const hello = await greeting;
    if (hello.code !== 220) throw new Error(`greeting refused with ${hello.code}: ${hello.text.slice(0, 120)}`);
    await step(`EHLO arova`, [250], "EHLO");
    if (config.user && config.pass) {
      await step("AUTH LOGIN", [334], "AUTH START");
      await step(Buffer.from(config.user).toString("base64"), [334], "AUTH USER");
      await step(Buffer.from(config.pass).toString("base64"), [235], "AUTH PASS");
    }
    await step(`MAIL FROM:<${config.fromAddress}>`, [250], "MAIL FROM");
    await step(`RCPT TO:<${mail.to}>`, [250, 251], "RCPT TO");
    await step("DATA", [354], "DATA");
    const message = buildMessage(config, mail);
    // Dot-stuffing is the protocol's own escaping for a body line that is a single dot.
    sendLine(socket, message.replace(/(^|\r\n)\./g, "$1..") + CRLF + ".");
    const reply = await readReply(socket, timeoutMs);
    if (reply.code !== 250) throw new Error(`The message was refused with ${reply.code}: ${reply.text.slice(0, 120)}`);
    sendLine(socket, "QUIT");
    return { ok: true, detail: `Delivered to ${mail.to}.` };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message.slice(0, 200) : "unknown SMTP error" };
  } finally {
    socket.destroy();
  }
}
