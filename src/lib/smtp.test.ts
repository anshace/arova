import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Socket } from "node:net";
import { buildMessage, sendMail, type SmtpConfig } from "./smtp.ts";

/** Spec 53 — the SMTP client speaks the real protocol; a mock server records what it said. */

const config: SmtpConfig = { host: "127.0.0.1", port: 0, user: "arova@example.com", pass: "secret", fromAddress: "arova@example.com" };
const NL = "\r\n";

function mockServer(script: string[], onMessage: (raw: string) => void): Promise<{ port: number; close: () => void }> {
  return new Promise(resolve => {
    const server = createServer((socket: Socket) => {
      // The client destroys the socket after QUIT — the reset that follows is expected, not an error.
      socket.on("error", () => {});
      let raw = "", dataBuffer = "", inData = false;
      // A real SMTP server greets unprompted the moment the connection opens.
      socket.write((script.shift() ?? "220 mock") + NL);
      socket.on("data", chunk => {
        raw += chunk.toString("utf8");
        while (true) {
          const idx = raw.indexOf(NL);
          if (idx === -1) break;
          const line = raw.slice(0, idx);
          raw = raw.slice(idx + 2);
          if (!inData) {
            const reply = script.shift();
            if (reply !== undefined) socket.write(reply + NL);
            if (line === "DATA") { inData = true; dataBuffer = ""; }
          } else if (line === ".") {
            onMessage(dataBuffer);
            socket.write("250 OK queued" + NL);
            inData = false;
          } else dataBuffer += line + NL;
        }
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as { port: number }).port, close: () => server.close() }));
  });
}

test("the client walks the conversation and delivers the message", async () => {
  let received = "";
  const server = await mockServer(["220 mock ready", "250 mock", "334 VXNlcm5hbWU6", "334 UGFzc3dvcmQ6", "235 OK", "250 OK", "250 OK", "354 go", "250 queued"], raw => { received = raw; });
  const result = await sendMail({ ...config, port: server.port }, { to: "owner@example.com", subject: "Morning digest", text: "One watch is failing." });
  server.close();
  assert.equal(result.ok, true, result.detail);
  assert.match(received, /Subject: Morning digest/);
  assert.match(received, /One watch is failing\./);
});

test("a refusal at any step names the exchange", async () => {
  const server = await mockServer(["220 mock ready", "550 no relay for you"], () => {});
  const result = await sendMail({ ...config, port: server.port }, { to: "owner@example.com", subject: "s", text: "b" });
  server.close();
  assert.equal(result.ok, false);
  assert.match(result.detail, /EHLO refused with 550/);
});

test("an invalid recipient is refused before any network", async () => {
  const result = await sendMail(config, { to: "not-an-email", subject: "s", text: "b" });
  assert.equal(result.ok, false);
  assert.match(result.detail, /not a valid email/);
});

test("buildMessage flattens hostile headers and dot-stuffs the body", () => {
  const raw = buildMessage(config, { to: "o@e.com", subject: "hi\r\nBcc: victim@e.com", text: "line\r\n.\r\nline" });
  // A newline cannot inject a second header — the CR/LF is flattened, so the text stays inside the Subject value.
  assert.doesNotMatch(raw, /\r\nBcc:/);
  assert.match(raw, /\r\n\.\.\r\n/, "a lone dot line is stuffed to two dots");
});
