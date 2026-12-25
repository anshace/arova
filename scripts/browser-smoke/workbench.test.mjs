import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { approvalFocusCases, assertApprovalFocus } from "../fixtures/approval-focus-smoke.mjs";
import { assertLegacyDialogs } from "../fixtures/legacy-dialog-smoke.mjs";
import { assertWorkbenchAccess } from "../fixtures/workbench-access-smoke.mjs";
import { boardFixture, seat } from "./fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const originHost = "127.0.0.1";
const listen = async server => {
  server.listen(0, originHost);
  await once(server, "listening");
  return server.address().port;
};
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
const json = (res, data, status = 200) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(data));
const sendFrame = (res, data) => res.write(`data: ${JSON.stringify(data)}\n\n`);
const syntheticDate = "2026-01-02T12:00:00Z";
const message = (id, content, subject, flags = {}) => ({ id, role: "assistant", content, kind: "message", createdAt: syntheticDate, metadata: flags, ...subject });

async function startBuiltWorkbench(t) {
  for (const name of [".env", ".env.local", ".env.production", ".env.production.local"]) {
    assert.ok(!existsSync(root + name), `Use a checkout without ${name} for the synthetic browser harness.`);
  }
  assert.ok(existsSync(root + ".next/BUILD_ID"), "Build the production Workbench before running the smoke suite.");
  const reserve = createServer();
  const port = await listen(reserve);
  await close(reserve);
  let log = "";
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", originHost, "--port", String(port)], {
    cwd: root,
    env: { PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", SCHEDULER_WORKER: "off", DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:1/browser_fixture_never_connected" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    try { await exited; } finally { clearTimeout(kill); }
  });
  for (const pipe of [child.stdout, child.stderr]) pipe.on("data", chunk => { log = (log + chunk).slice(-3000); });
  for (let n = 0; n < 60; n++) {
    if (child.exitCode !== null || child.signalCode !== null) assert.fail(log);
    try {
      const res = await fetch(`http://${originHost}:${port}/`, { redirect: "error", signal: AbortSignal.timeout(1000) });
      const text = await res.text();
      if (res.ok && text.includes("/_next/")) return port;
    } catch { /* Start-up is bounded; next attempt checks the process state. */ }
    await delay(100);
  }
  assert.fail(`Built Workbench did not start: ${log}`);
}

async function openFixture(t, browser, appPort, width, { board = boardFixture(), signIn = false, onAction, attachment } = {}) {
  const requests = [];
  const unexpected = [];
  const runtimeErrors = [];
  const sockets = [];
  const provider = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, "http://fixture.invalid").pathname;
      if (pathname === "/api/push/vapid" && req.method === "GET") return json(res, { configured: false }, 501);
      if (pathname === "/api/board" && req.method === "GET") {
        if (signIn) return json(res, { code: "SIGN_IN_REQUIRED", providers: [{ name: "stub", label: "Synthetic IdP" }], error: "Sign in." }, 401);
        return json(res, board);
      }
      if (pathname === "/api/board" && req.method === "POST") {
        let bytes = "";
        for await (const chunk of req) {
          bytes += chunk.toString();
          assert.ok(bytes.length < 32_000, "fixture request exceeded expected size");
        }
        const body = JSON.parse(bytes);
        requests.push({ body, workspace: req.headers["x-arova-workspace"] });
        assert.equal(req.headers["x-arova-workspace"], board.workspace.id);
        if (onAction) return await onAction(req, res, body);
      }
      if (pathname === "/api/upload" && req.method === "POST" && attachment) {
        let bytes = "";
        for await (const chunk of req) {
          bytes += chunk.toString();
          assert.ok(bytes.length < 4096, "fixture upload exceeded expected size");
        }
        assert.match(bytes, /fixture\.txt/);
        return json(res, { ok: true, attachments: [attachment] });
      }
      // Only fetch built page assets from the isolated child; never proxy a real API.
      if (req.method === "GET" && (pathname === "/" || pathname === "/favicon.ico" || pathname.startsWith("/_next/static/"))) {
        const upstream = httpRequest({ host: originHost, port: appPort, path: req.url, method: "GET" }, response => {
          res.writeHead(response.statusCode, response.headers);
          response.pipe(res);
        });
        upstream.on("error", error => { unexpected.push(error.message); res.destroy(); });
        upstream.end();
        return;
      }
      unexpected.push(`${req.method} ${pathname}`);
      return json(res, { error: "Unexpected browser fixture request" }, 400);
    } catch (error) {
      unexpected.push(error.message);
      if (res.headersSent) res.destroy();
      else return json(res, { error: "Fixture assertion failed" }, 500);
    }
  });
  const port = await listen(provider);
  t.after(() => close(provider));
  const url = `http://${originHost}:${port}/`;
  const context = await browser.newContext({ viewport: { width, height: 850 }, timezoneId: "UTC", serviceWorkers: "block" });
  t.after(async () => {
    try { await context.close(); }
    finally {
      assert.deepEqual(unexpected, []);
      assert.deepEqual(runtimeErrors, []);
      assert.deepEqual(sockets, []);
    }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => runtimeErrors.push(error.message));
  page.on("websocket", socket => sockets.push(socket.url()));
  await context.route("**/*", route => new URL(route.request().url()).origin === new URL(url).origin
    ? route.continue() : route.abort("blockedbyclient"));
  return { page, url, requests };
}

const shown = locator => locator.waitFor({ state: "visible" });
const focused = async (page, locator) => {
  const handle = await locator.elementHandle();
  try { await page.waitForFunction(el => document.activeElement === el, handle); }
  finally { await handle.dispose(); }
};
const noOverflow = async page => {
  const dimensions = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  assert.ok(dimensions[0] <= dimensions[1], `horizontal page overflow: ${dimensions.join(" > ")}`);
};
async function activateSeat(page, name) {
  const composer = page.getByRole("textbox", { name: `Message ${name}`, exact: true });
  if (await composer.isVisible()) return composer;
  const menu = page.getByRole("button", { name: "Open the section menu" });
  const agentRail = page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Agents", exact: true });
  const card = page.locator(".agent-card").filter({ hasText: name });
  if (await menu.isVisible()) {
    if (await menu.getAttribute("aria-expanded") !== "true") await menu.click();
    if (await agentRail.getAttribute("aria-current") !== "page") await agentRail.click();
    await page.locator("#section-panel").getByRole("button", { name: new RegExp(name) }).first().click();
  } else if (await card.isVisible()) {
    await card.click();
  } else {
    if (await agentRail.getAttribute("aria-current") !== "page") await agentRail.click();
    await page.locator("#section-panel").getByRole("button", { name: new RegExp(name) }).first().click();
  }
  await shown(composer);
  return composer;
}

test("Workbench Chromium smoke (built client, synthetic same-origin APIs, no external network)", { timeout: 180_000 }, async t => {
  const appPort = await startBuiltWorkbench(t);
  const browser = await chromium.launch({
    executablePath: process.env.AROVA_BROWSER_EXECUTABLE || undefined,
    args: ["--disable-background-networking", "--disable-dev-shm-usage"],
  });
  t.after(() => browser.close());

  for (const width of [320, 390, 1280]) {
    await t.test(`required sign-in gate is truthful at ${width}px`, async t => {
      const { page, url, requests } = await openFixture(t, browser, appPort, width, { signIn: true });
      await page.goto(url);
      await shown(page.getByRole("heading", { name: "Sign in to Arova" }));
      assert.equal(await page.getByRole("link", { name: "Sign in with Synthetic IdP" }).getAttribute("href"), "/api/auth/start?provider=stub");
      assert.deepEqual(requests, []);
      await noOverflow(page);
    });
    await t.test(`empty board opens a keyboard dialog and lands on the first agent at ${width}px`, async t => {
      const board = boardFixture({ empty: true });
      const { page, url, requests } = await openFixture(t, browser, appPort, width, {
        board, onAction: (_, res, body) => {
          assert.equal(body.action, "createAgent");
          assert.equal(body.name, "Synthetic Nova");
          assert.equal(body.role, "Fixture analyst");
          board.agents.push(seat("nova", body.name));
          return json(res, { ok: true, agentId: "nova", board });
        },
      });
      await page.goto(url);
      const opener = page.getByRole("button", { name: "Create your first agent", exact: true });
      await opener.focus();
      await opener.press("Enter");
      const dialog = page.getByRole("dialog", { name: "New agent" });
      await shown(dialog);
      const name = dialog.getByRole("textbox", { name: "Name", exact: true });
      await focused(page, name);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await focused(page, opener);
      await opener.press("Enter");
      await name.fill("Synthetic Nova");
      await dialog.getByRole("textbox", { name: "What do they do?" }).fill("Fixture analyst");
      await dialog.getByRole("button", { name: "Create agent", exact: true }).press("Enter");
      const composer = page.getByRole("textbox", { name: "Message Synthetic Nova" });
      await shown(composer);
      await focused(page, page.locator("main.sheet"));
      assert.equal(requests.length, 1);
      await noOverflow(page);
    });
  }

  await t.test("direct Send/Stop retains a partial, isolates drafts and never sends a removed attachment", async t => {
    const board = boardFixture({ twoSeats: true });
    const attachment = { id: "file-1", name: "fixture.txt", mime: "text/plain", size: 7 };
    const { page, url, requests } = await openFixture(t, browser, appPort, 390, { board, attachment, onAction: (_, res, body) => {
      assert.equal(body.action, "sendMessage");
      assert.equal(body.agentId, "desk");
      assert.equal(body.attachments, undefined);
      assert.equal(body.content, "Question for Desk");
      assert.equal(body.stream, true);
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      sendFrame(res, { type: "delta", text: "Partial browser fixture." });
      res.on("close", () => board.messages.push(message("p1", "Partial browser fixture.", { agentId: "desk", teamId: null }, { incomplete: true, stopped: true })));
    } });
    await page.goto(url);
    let composer = await activateSeat(page, "Desk");
    await composer.fill("Question for Desk");
    await page.locator("#composer-files-input").setInputFiles({ name: "fixture.txt", mimeType: "text/plain", buffer: Buffer.from("fixture") });
    const remove = page.getByRole("button", { name: "Remove fixture.txt from draft" });
    await remove.press("Enter");
    await focused(page, composer);
    await remove.waitFor({ state: "hidden" });
    const second = await activateSeat(page, "Studio");
    assert.equal(await second.inputValue(), "");
    await second.fill("Second independent draft.");
    composer = await activateSeat(page, "Desk");
    assert.equal(await composer.inputValue(), "Question for Desk");
    const sendButton = page.getByRole("button", { name: "Send message", exact: true });
    await sendButton.press("Enter");
    const stop = page.locator(".composer").getByRole("button", { name: "Stop this reply", exact: true });
    await shown(stop);
    await focused(page, stop);
    await shown(page.getByText("Partial browser fixture.", { exact: true }));
    await stop.press("Enter");
    await stop.waitFor({ state: "detached" });
    await focused(page, composer);
    await shown(page.getByText(/saved and marked partial/));
    await shown(page.getByText("Partial browser fixture.", { exact: true }));
    assert.equal(requests.length, 1);
    await noOverflow(page);
  });

  await t.test("routine failure preserves form, successful retry sends the same schedule", async t => {
    const board = boardFixture();
    let attempts = 0;
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board, onAction: (_, res, body) => {
      assert.equal(body.action, "createRoutine");
      if (++attempts === 1) return json(res, { error: "Fixture failure" }, 400);
      return json(res, { ok: true, board });
    } });
    await page.goto(url);
    await activateSeat(page, "Desk");
    const open = page.getByRole("button", { name: "Routine", exact: true });
    await open.press("Enter");
    const dialog = page.getByRole("dialog", { name: "New routine" });
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    const details = dialog.getByRole("textbox", { name: "What should they do?" });
    await shown(dialog);
    await focused(page, name);
    await name.fill("Fixture schedule");
    await details.fill("Read the test board.");
    const save = dialog.getByRole("button", { name: "Save routine" });
    await save.press("Enter");
    await shown(dialog.getByRole("alert"));
    assert.equal(await name.inputValue(), "Fixture schedule");
    assert.equal(await details.inputValue(), "Read the test board.");
    await save.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await focused(page, open);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1]);
    assert.equal(requests[1].body.schedule, "Every day at 8:00 AM");
  });

  await t.test("an earlier routine response cannot dismiss or overwrite a newly opened form", async t => {
    const board = boardFixture();
    const pending = Promise.withResolvers(), respond = Promise.withResolvers();
    t.after(() => respond.resolve());
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board, onAction: async (_, res, body) => {
      assert.equal(body.action, "createRoutine");
      assert.equal(body.name, "Original delayed fixture");
      pending.resolve();
      await respond.promise;
      return json(res, { ok: true, board });
    } });
    await page.goto(url);
    await activateSeat(page, "Desk");
    const open = page.getByRole("button", { name: "Routine", exact: true });
    const dialog = page.getByRole("dialog", { name: "New routine" });
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    const details = dialog.getByRole("textbox", { name: "What should they do?" });
    await open.press("Enter");
    await name.fill("Original delayed fixture");
    await details.fill("Fixture instructions.");
    await dialog.getByRole("button", { name: "Save routine" }).press("Enter");
    await Promise.race([pending.promise, delay(8000, undefined, { ref: false }).then(() => assert.fail("Synthetic routine request did not start"))]);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await open.press("Enter");
    await name.fill("Second unsubmitted draft");
    const returned = page.waitForResponse(response => response.url() === url + "api/board" && response.request().method() === "POST");
    respond.resolve();
    await returned;
    await dialog.locator("form:not([aria-busy])").waitFor({ state: "visible" });
    assert.equal(await name.inputValue(), "Second unsubmitted draft");
    assert.equal(requests.length, 1);
  });

  await t.test("team brief Stop keeps its partial post in the team channel", async t => {
    const board = boardFixture();
    board.teams = [{ id: "fixtures", name: "Fixture Team", brief: "Synthetic", leadAgentId: "desk", creatorAgentId: null, createdAt: syntheticDate }];
    board.agents[0].teamId = "fixtures";
    board.agents[0].provider = "fixture";
    board.profiles = [{ name: "fixture", label: "Synthetic model", model: "fixture", configured: true, builtIn: false, maxContextTokens: 8192, modelPinned: true }];
    board.modelConfigured = true;
    board.providers = { fixture: true };
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board, onAction: (_, res, body) => {
      assert.equal(body.action, "briefOrg");
      assert.equal(body.teamId, "fixtures");
      assert.equal(body.content, "Synthetic brief for the team.");
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      sendFrame(res, { type: "start", runId: "brief-run", teamId: "fixtures", provider: "fixture", label: "Synthetic model", model: "fixture" });
      sendFrame(res, { type: "delta", text: "Partial team evidence." });
      res.on("close", () => board.messages.push(message("team-evidence", "Partial team evidence.", { agentId: "desk", teamId: "fixtures" }, { incomplete: true, stopped: true })));
    } });
    await page.goto(url);
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Agents", exact: true }).click();
    await page.getByRole("button", { name: "Open the Fixture Team channel" }).click();
    const composer = page.getByRole("textbox", { name: "Brief Desk", exact: true });
    await composer.fill("Synthetic brief for the team.");
    await page.getByRole("button", { name: "Brief the organisation", exact: true }).press("Enter");
    const stop = page.locator(".composer").getByRole("button", { name: "Stop the brief", exact: true });
    await shown(stop);
    await focused(page, stop);
    await shown(page.getByText("Partial team evidence.", { exact: true }));
    await stop.press("Enter");
    await stop.waitFor({ state: "detached" });
    await focused(page, composer);
    await shown(page.getByText("Partial team evidence.", { exact: true }));
    assert.deepEqual(requests.map(entry => entry.body.action), ["briefOrg"]);
  });

  await t.test("settings distinguish explicit zero retention from inherited defaults", async t => {
    const board = boardFixture();
    const { page, url, requests } = await openFixture(t, browser, appPort, 1280, { board, onAction: (_, res, body) => {
      assert.deepEqual(body, { action: "updateRetention", eventsDays: 0, usageDays: null });
      board.workspace.retentionEventsDays = 0;
      return json(res, { ok: true, board });
    } });
    await page.goto(url);
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Settings", exact: true }).click();
    const events = page.getByRole("spinbutton", { name: "Events retention days" });
    const usage = page.getByRole("spinbutton", { name: "Usage retention days" });
    assert.equal(await events.inputValue(), "");
    assert.equal(await usage.inputValue(), "");
    await events.fill("0");
    await page.getByRole("button", { name: "Save retention" }).press("Enter");
    await shown(page.getByText("Retention saved", { exact: true }));
    await page.reload();
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Settings", exact: true }).click();
    assert.equal(await events.inputValue(), "0");
    assert.equal(await usage.inputValue(), "");
    assert.equal(requests.length, 1);
  });

  for (const width of [390, 1280]) {
    await t.test(`legacy settings, nested confirmation, Run and team dialog focus at ${width}px`, async t => {
      const board = boardFixture();
      const { page, url } = await openFixture(t, browser, appPort, width, { board });
      await assertLegacyDialogs(page, url, board);
      await noOverflow(page);
    });
  }

  for (const role of ["viewer", "operator", "member", "owner", null]) {
    await t.test(`Workbench permissions for ${role ?? "cookie demo"}`, async t => {
      const board = boardFixture({ empty: true });
      const { page, url } = await openFixture(t, browser, appPort, 1280, { board });
      await assertWorkbenchAccess(page, url, board, role);
      await noOverflow(page);
    });
  }

  for (const [index, approval] of approvalFocusCases.entries()) {
    await t.test(`approval keyboard focus and status transition (${index + 1})`, async t => {
      const board = boardFixture();
      const { page, url } = await openFixture(t, browser, appPort, 1280, { board });
      await assertApprovalFocus(page, url, board, approval);
      await noOverflow(page);
    });
  }
});
