// Exercise the actual Workbench with a fresh Playwright page and an isolated synthetic
// empty board. No account sign-in, real workspace, message delivery or credential is used.
import assert from "node:assert/strict";

export async function assertWorkbenchAccess(page, url, fixture, role) {
  const board = structuredClone(fixture);
  board.auth.requireSignin = role !== null;
  board.identity.signedIn = role ? { name: "Fixture member", email: "role@example.invalid", role } : null;
  board.identity.workspaces = role ? [
    { id: board.workspace.id, name: "Current fixture", role, paused: false },
    { id: "00000000-0000-4000-8000-000000000002", name: "Other fixture", role, paused: false },
  ] : [];
  board.identity.people = [];
  board.agents = []; board.teams = []; board.messages = []; board.runs = []; board.routines = [];
  board.approvals = [{id:"approval",agentId:null,title:"Fixture review",detail:"Synthetic only",status:"PENDING",createdAt:"2026-01-01T00:00:00Z"}];
  board.overview.nextApprovalExpiryMs = null;
  board.workspace.timezone = "America/New_York"; board.queue.paused = false;
  board.research.projects = []; board.toolPolicy.credentialKeyConfigured = true;
  const posts = [];
  await page.route("**/api/**", async route => {
    const r = route.request();
    if (r.method() === "POST") {
      posts.push(r.postDataJSON());
      return route.fulfill({json:{board}});
    }
    if (new URL(r.url()).pathname === "/api/board") return route.fulfill({json:board});
    return route.fulfill({json:{configured:false}});
  });
  await page.goto(url);
  const readOnly = role === "viewer", ownerOnlyUnavailable = role !== null && role !== "owner";
  const rail = page.getByRole("navigation", {name:"Sections"});
  await rail.getByRole("button",{name:"Agents",exact:true}).click();
  assert.equal(await page.getByRole("button",{name:"Create your first agent",exact:true}).isDisabled(), readOnly);
  for (const section of ["Organisation","Research","Automations"]) {
    await rail.getByRole("button",{name:section,exact:true}).click();
    assert.equal(await page.getByRole("button",{name:"Create new",exact:true}).isDisabled(),readOnly);
  }
  const activity = rail.getByRole("button", { name: "Activity record", exact: true });
  const approval = page.locator(".board-body").getByRole("button",{name:"Approve",exact:true});
  // The real stylesheet hides Activity until opened. A raw React bundle fixture does not.
  const wasOpen = await activity.getAttribute("aria-pressed") === "true";
  if (!wasOpen) await activity.click();
  assert.equal(await approval.isDisabled(),readOnly);
  if (readOnly) await approval.evaluate(el=>el.click());
  if (!wasOpen) await activity.click();
  await rail.getByRole("button",{name:"Integrations",exact:true}).click();
  await page.locator("#section-panel").getByRole("button",{name:/Credential vault/i}).click();
  assert.equal(await page.locator("#cred-label").isDisabled(),ownerOnlyUnavailable);
  await rail.getByRole("button",{name:"Settings",exact:true}).click();
  assert.equal(await page.locator("#ws").isDisabled(),readOnly);
  assert.ok((await page.getByRole("link",{name:"Export full JSON",exact:true}).getAttribute("href")).includes(encodeURIComponent(board.workspace.id)));
  if (role) {
    const select=page.getByLabel("Active workspace",{exact:true}); await select.selectOption("00000000-0000-4000-8000-000000000002");
    assert.equal(await page.getByRole("button",{name:"Open selected workspace"}).isEnabled(),true);
    assert.equal(await page.getByRole("button",{name:"Sign out",exact:true}).isEnabled(),true);
  }
  if (readOnly) assert.deepEqual(posts,[],"viewer attempted a write (including automatic time zone or approval)");
}
