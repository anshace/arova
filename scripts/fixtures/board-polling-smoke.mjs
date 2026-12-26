import assert from "node:assert/strict";

// Fresh page with a fake browser clock; every board read and decision is mocked.
export async function assertBoardPolling(page,url,seed) {
  await page.clock.install({time:new Date("2026-01-01T12:00:00Z")});
  const base=structuredClone(seed), id=base.workspace.id, now=Date.UTC(2026,0,1,12);
  base.identity.signedIn={name:"Owner",email:"fixture@example.invalid",role:"owner"};
  base.messages=[];base.queue.paused=true;base.routines=[];base.overview.nextApprovalExpiryMs=null;
  base.approvals=[{id:"poll-fixture",agentId:null,title:"Fixture decision",status:"PENDING",detail:"Synthetic detail",createdAt:new Date(now).toISOString()}];
  const board=phase=>({...base,overview:{...base.overview,approvalCheckedAtMs:now},runs:[{id:"poll-run",agentId:null,title:"Polling "+phase,summary:"Synthetic",status:phase==="terminal"?"COMPLETED":"RUNNING",longRunning:phase==="old",startedAt:new Date(now-(phase==="old"?3_600_000:30_000)).toISOString(),initiator:"person",completedAt:null}]});
  let reads=0, posts=0, phase="fresh", hold=false, release;
  await page.route("**/api/**",async route=>{
    if(new URL(route.request().url()).pathname!=="/api/board")return route.fulfill({json:{configured:false}});
    if(route.request().method()==="POST"){posts++;assert.equal(route.request().postDataJSON().action,"decideApproval");base.approvals[0].status="APPROVED";phase="terminal";return route.fulfill({json:{board:board(phase)}});}
    reads++;
    if(hold){await new Promise(r=>{release=r;});return route.fulfill({status:401,json:{code:"SIGN_IN_REQUIRED",providers:[]}});}
    return route.fulfill({json:board(phase)});
  });
  await page.goto(url);const nav=page.getByRole("navigation",{name:"Sections"});await nav.waitFor();
  const toggle=nav.getByRole("button",{name:"Activity record",exact:true});if(await toggle.getAttribute("aria-pressed")!=="true")await toggle.click();
  const refresh=page.getByRole("button",{name:"Refresh activity"});const flush=async()=>{await page.evaluate(()=>Promise.resolve());};
  await page.getByText("Polling fresh",{exact:true}).first().waitFor();
  // A slow browser startup can legitimately consume a five-second tick before the
  // first deliberate jump. Measure relative to the observed settled starting point.
  const initialReads=reads;assert.ok(initialReads>=1);phase="old";
  await page.clock.fastForward(5001);await page.getByText("Polling old",{exact:true}).first().waitFor();assert.equal(reads,initialReads+1);
  await page.clock.fastForward(45000);await flush();assert.equal(reads,initialReads+1,"old uncertain record should not use five-second polling");
  async function visibility(state){await page.evaluate(s=>{Object.defineProperty(document,"visibilityState",{configurable:true,value:s});document.dispatchEvent(new Event("visibilitychange"));},state);}
  await visibility("hidden");await page.clock.fastForward(120000);assert.equal(reads,initialReads+1);
  phase="terminal";await visibility("visible");await page.getByText("Polling terminal",{exact:true}).first().waitFor();assert.equal(reads,initialReads+2);
  await page.clock.fastForward(120000);assert.equal(reads,initialReads+2,"terminal status must stop this loop");
  // Competing parallel refresh signals join the same in-flight read. A newer successful
  // decision supersedes its old 401; it must not clear the current authenticated board.
  hold=true;
  await refresh.click();await refresh.click();await flush();assert.equal(reads,initialReads+3);
  const approve=page.locator(".board-body").getByRole("button",{name:"Approve",exact:true});await approve.click();
  await approve.waitFor({state:"detached"});assert.equal(posts,1);assert.ok(release);release();
  await flush();await page.clock.fastForward(1000);
  assert.equal(await refresh.isVisible(),true);assert.equal(await page.getByText("Sign in to open your workspace.").count(),0);
  assert.equal(base.workspace.id,id);assert.equal(reads,initialReads+3);
}
