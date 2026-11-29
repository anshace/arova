/**
 * A scripted SMTP server for live verification (spec 53). `node scripts/mock-smtp.cjs`.
 * SMTP listens on 3104 and records every accepted message; an HTTP status endpoint on 3105
 * (`/_posted`) returns them, mock-slack style.
 */
const net = require("node:http") ? require("node:net") : null;
const http = require("node:http");

const NL = "\r\n";
const posted = [];

const smtp = net.createServer(socket => {
  socket.on("error", () => {});
  let raw = "", dataBuffer = "", inData = false, envelope = { from: null, to: [] };
  socket.write("220 mock-smtp ready" + NL);
  socket.on("data", chunk => {
    raw += chunk.toString("utf8");
    while (true) {
      const idx = raw.indexOf(NL);
      if (idx === -1) break;
      const line = raw.slice(0, idx);
      raw = raw.slice(idx + 2);
      if (!inData) {
        const cmd = line.toUpperCase();
        if (cmd.startsWith("EHLO") || cmd.startsWith("HELO")) socket.write("250 mock-smtp greets you" + NL);
        else if (cmd.startsWith("AUTH LOGIN")) socket.write("334 VXNlcm5hbWU6" + NL);
        else if (cmd.startsWith("MAIL FROM:")) { envelope.from = line.slice(10).replace(/[<>]/g, ""); socket.write("250 OK" + NL); }
        else if (cmd.startsWith("RCPT TO:")) { envelope.to.push(line.slice(8).replace(/[<>]/g, "")); socket.write("250 OK" + NL); }
        else if (cmd === "DATA") { inData = true; dataBuffer = ""; socket.write("354 end with ." + NL); }
        else socket.write("250 OK" + NL);
      } else if (line === ".") {
        posted.push({ from: envelope.from, to: envelope.to, raw: dataBuffer });
        envelope = { from: null, to: [] };
        inData = false;
        socket.write("250 queued" + NL);
      } else dataBuffer += line + NL;
    }
  });
});
smtp.listen(3104, "127.0.0.1", () => console.log("mock smtp on 127.0.0.1:3104"));

const status = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ posted }));
});
status.listen(3105, "127.0.0.1", () => console.log("mock smtp status on http://127.0.0.1:3105/_posted"));
