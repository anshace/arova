// Runs with a fresh Playwright page per case, a synthetic board containing one seat,
// and a disposable Workbench URL. The suite may use a running Next build or bundled
// Workbench; no real backend, workspace, provider or decision is used.
import assert from "node:assert/strict";

export const approvalFocusCases = [
  { decision: "APPROVED" }, { decision: "REJECTED", thread: true }, {},
  { outside: true }, { decision: "REJECTED", offWindow: true },
];

export async function assertApprovalFocus(page, url, fixture, { decision, thread, outside, offWindow }) {
  const board = structuredClone(fixture);
  const seat = board.agents[0];
  assert.ok(seat, "a synthetic seat is required");
  const id = "focus-approval", messageId = "focus-msg", createdAt = "2026-01-01T12:00:00Z";
  board.workspace.timezone = "UTC";
  board.queue.paused = true;
  board.runs = []; board.routines = []; board.events = []; board.delegations = [];
  board.approvals = [{ id, agentId: seat.id, title: "Fixture decision", detail: "Keyboard focus check", createdAt, status: "PENDING" }];
  board.messages = thread ? [{ id: messageId, agentId: seat.id, teamId: null, role: "assistant", kind: "approval_request", content: "", metadata: { approvalId: id }, createdAt }] : [];
  if (offWindow) board.events = Array.from({ length: 25 }, (_, i) => ({ id: "e" + i, type: "team.created", detail: "Fixture", createdAt: "2026-01-02T12:00:00Z" }));
  board.overview.approvalCheckedAtMs = 1000;
  // Advance the expiry explicitly only after focus has been placed. The clock can
  // otherwise expire a two-second fixture during a slow browser startup.
  board.overview.nextApprovalExpiryMs = decision ? null : 31_000;
  if (!decision) await page.clock.install({ time: new Date("2026-01-01T12:00:00Z") });
  const requests = [];
  let reads = 0;
  await page.route("**/api/**", async route => {
    const req = route.request();
    if (new URL(req.url()).pathname !== "/api/board") return route.abort();
    if (req.method() === "GET") {
      if (++reads > 1 && !decision) { board.approvals[0].status = "EXPIRED"; board.overview.nextApprovalExpiryMs = null; }
      return route.fulfill({ json: board });
    }
    const input = req.postDataJSON();
    requests.push(input);
    if (input.action !== "decideApproval" || input.approvalId !== id || !decision || input.decision !== decision) return route.fulfill({ status: 400, json: {error: "Unexpected fixture action"} });
    board.approvals[0].status = decision;
    return route.fulfill({ json: { board } });
  });
  await page.goto(url);
  if (!thread) {
    // Open the Activity record from the real starting view, including narrow layouts.
    const activity = page.getByRole("button", {name: "Activity record", exact: true});
    if (await activity.getAttribute("aria-pressed") !== "true") await activity.click();
  }
  const actions = page.locator(thread ? ".propose" : ".board-body");
  const button = actions.getByRole("button", { name: decision === "APPROVED" ? "Approve" : "Reject", exact: true });
  await button.focus();
  if (outside) await page.getByRole("button", { name: "Activity record", exact: true }).focus();
  if (decision) await button.press("Enter");
  else await page.clock.fastForward(31_000);
  await button.waitFor({ state: "detached" });
  const target = offWindow ? "approval-record-heading" : thread ? "approval-message-" + messageId : "approval-record-a" + id;
  assert.equal(await page.evaluate(() => document.activeElement?.id), outside ? "" : target);
  if (outside) assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Activity record");
  else assert.ok((await page.getByRole("status").allTextContents()).includes("Fixture decision: " + (decision || "EXPIRED").toLowerCase()));
  assert.deepEqual(requests, decision ? [{ action: "decideApproval", approvalId: id, decision }] : []);
}
