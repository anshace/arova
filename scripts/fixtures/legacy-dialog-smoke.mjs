import assert from "node:assert/strict";

// Fresh synthetic Workbench page per viewport. This fixture explicitly refuses all
// mutating operations except for two mocked team requests, one delayed and one failed.
export async function assertLegacyDialogs(page, url, fixture) {
  const b=structuredClone(fixture), seat=b.agents[0], createdAt="2026-01-01T00:00:00Z";
  assert.ok(seat);
  b.queue.paused=true; b.workspace.timezone="UTC"; b.approvals=[]; b.overview.nextApprovalExpiryMs=null;
  b.identity.signedIn={name:"Fixture",email:"f@example.invalid",role:"owner"};
  b.messages=[{id:"fixture-message",agentId:seat.id,teamId:null,content:"Synthetic history",role:"user",kind:"message",metadata:{},createdAt}];
  b.runs=[{ id:"fixture-run",agentId:seat.id,title:"Synthetic recorded run",summary:"Verified example",status:"COMPLETED",startedAt:createdAt,completedAt:createdAt,initiator:"person" }];
  const posts=[];let release;
  await page.route("**/api/**",async route=>{
    const req=route.request();
    if(new URL(req.url()).pathname!=="/api/board")return route.fulfill({json:{configured:false}});
    if(req.method()==="GET")return route.fulfill({json:b});
    const input=req.postDataJSON();posts.push(input.action);
    if(input.action!=="createEmptyTeam")return route.fulfill({status:400,json:{error:"Unexpected fixture action"}});
    if(posts.length===1)return route.fulfill({status:400,json:{error:"Synthetic refusal"}});
    await new Promise(r=>{release=r;});return route.fulfill({json:{teamId:"synthetic-team",board:b}});
  });
  const activeName=()=>page.evaluate(()=>document.activeElement?.textContent?.trim());
  await page.goto(url);
  const settings=page.getByRole("button",{name:"Agent",exact:true});
  await settings.click();
  const dialog=page.getByRole("dialog",{name:seat.name+" settings",exact:true});
  const close=dialog.getByRole("button",{name:"Close",exact:true});
  assert.equal(await close.evaluate(el=>el===document.activeElement),true);
  await page.keyboard.press("Shift+Tab"); assert.equal(await activeName(),"Delete agent");
  const del=dialog.getByRole("button",{name:"Delete agent",exact:true}); await del.click();
  const alert=page.getByRole("alertdialog");
  assert.equal(await alert.getByRole("button",{name:"Keep it"}).evaluate(el=>el===document.activeElement),true);
  assert.equal(await page.locator('[aria-labelledby="agent-settings-title"]').evaluate(el=>!!el.closest("[inert]")),true,"underlying settings is inert");
  await page.locator('[aria-labelledby="agent-settings-title"] button[aria-label="Close"]').evaluate(el=>el.focus());
  assert.equal(await alert.getByRole("button",{name:"Keep it"}).evaluate(el=>el===document.activeElement),true);
  await page.keyboard.press("Escape");await alert.waitFor({state:"detached"});
  assert.equal(await del.evaluate(el=>el===document.activeElement),true,"cancel returns to exact settings control");
  await page.keyboard.press("Escape");await dialog.waitFor({state:"detached"});
  assert.equal(await settings.evaluate(el=>el===document.activeElement),true);
  const rail=page.getByRole("navigation",{name:"Sections"});const activity=rail.getByRole("button",{name:"Activity record",exact:true});
  if(await activity.getAttribute("aria-pressed")!=="true")await activity.click();
  const runButton=page.locator(".board").getByRole("button",{name:/Synthetic recorded run/});await runButton.click();
  const run=page.getByRole("dialog",{name:"Synthetic recorded run"});
  assert.equal(await run.getByRole("button",{name:"Close",exact:true}).evaluate(el=>el===document.activeElement),true);
  await page.keyboard.press("Escape");assert.equal(await runButton.evaluate(el=>el===document.activeElement),true);
  const dismissActivity=page.getByRole("button",{name:"Close activity",exact:true});
  if(await dismissActivity.isVisible())await dismissActivity.click();else if(await activity.getAttribute("aria-pressed")==="true")await activity.click();
  await rail.getByRole("button",{name:"Organisation",exact:true}).click();
  const newTeam=page.getByRole("button",{name:"Create new",exact:true});await newTeam.click();
  const team=page.getByRole("dialog",{name:"New team",exact:true}),name=team.getByLabel("Team name",{exact:true});
  assert.equal(await name.evaluate(el=>el===document.activeElement),true);
  await name.fill("New fixture");await name.dispatchEvent("keydown",{key:"Escape",isComposing:true,bubbles:true});
  assert.equal(await team.isVisible(),true);assert.equal(await name.evaluate(el=>el===document.activeElement),true);
  await team.getByRole("button",{name:"Create team",exact:true}).click();await team.getByRole("alert").waitFor();
  assert.equal(await name.inputValue(),"New fixture");
  await team.getByRole("button",{name:"Create team",exact:true}).click();
  await team.getByRole("button",{name:"Cancel",exact:true}).click();await team.waitFor({state:"detached"});
  assert.equal(await newTeam.evaluate(el=>el===document.activeElement),true);
  await newTeam.click();await name.fill("A new draft");assert.ok(release);release();
  await page.waitForFunction(()=>!document.querySelector('[aria-busy="true"]'));
  assert.equal(await team.isVisible(),true);assert.equal(await name.inputValue(),"A new draft");
  assert.deepEqual(posts,["createEmptyTeam","createEmptyTeam"]);
}
