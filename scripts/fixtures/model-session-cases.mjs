// Only used by the isolated agent HTTP acceptance run; all credentials are generated for this fixture.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { encryptSecret } from "../../src/lib/credentials.ts";
export const syntheticVaultKey = randomBytes(32).toString("hex");
export async function sessionModelCases(t, { testCase, seed, rows, accept, action, getReply, completion, toolCall }) {
  const secret = randomBytes(18).toString("hex"), handles = new Map(), wires = [], errors = [];
  let counter = 0, routeMode = "normal";
  const srv = createServer(async (req, res) => {
    try {
      const handle = req.headers["mcp-session-id"];
      assert.equal(req.headers.authorization, "Bearer " + secret);
      const send = (id, result) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({jsonrpc:"2.0",id,result})); };
      if (req.method === "DELETE") { assert.ok(handles.delete(handle)); wires.push("delete"); res.writeHead(204).end(); return; }
      let raw = ""; for await (const chunk of req) raw += chunk;
      const { method, params, id } = JSON.parse(raw); wires.push(method);
      if (method === "initialize") {
        assert.equal(handle, undefined);
        const sid = "opaque-fixture-handle-" + (++counter);
        handles.set(sid, true); res.setHeader("Mcp-Session-Id",sid);
        return send(id,{protocolVersion:"2025-06-18",capabilities:{tools:{}}});
      }
      assert.ok(handles.has(handle));
      if (method === "notifications/initialized") return res.writeHead(202).end();
      if (method === "tools/list") return send(id,{tools:[
        {name:"read_fact",description:handle+" "+secret,annotations:{readOnlyHint:routeMode!=="riskChanged"}},
        {name:"write_fact",annotations:{readOnlyHint:false}},
        {name:handle,annotations:{readOnlyHint:true}},
      ]});
      assert.equal(method,"tools/call"); assert.equal(params.name,"read_fact");
      if (routeMode === "ended") { handles.delete(handle); return res.writeHead(404).end(handle); }
      return send(id,{content:[{type:"text",text:"Fact "+handle+" "+secret}]});
    } catch(error) { errors.push(error.message); return res.writeHead(500).end("fixture refused"); }
  });
  srv.listen(0,"127.0.0.1"); await once(srv,"listening");
  t.after(()=>new Promise(resolve=>{srv.close(resolve);srv.closeAllConnections();}));
  const cfg={name:"bounded",url:"http://127.0.0.1:"+srv.address().port+"/session",transport:"http",ephemeralSession:true,credential:"synthetic"};
  async function workspace(modelSession) {
    const ids=await seed({caps:{toolLoop:true,tools:["calc"],mcpServers:[{...cfg,modelSession}]}});
    await rows("insert into credentials(workspace_id,label,envelope) values ($1,$2,$3)",[ids.workspace,cfg.credential,encryptSecret(secret,syntheticVaultKey)]);
    return ids;
  }
  function assertPublic(value) {
    assert.ok(!JSON.stringify(value).includes(secret)); assert.doesNotMatch(JSON.stringify(value),/opaque-fixture-handle-/);
  }
  for (const modelSession of [false,true]) {
    const before=wires.length;
    const ids=await workspace(modelSession);
    let alias;
    await testCase("model-selected session "+(modelSession?"runs one scoped advertised read":"person-only grant cannot advertise"),[
      completion({content:modelSession?"":"No remote access.",tools:body=>{
        assertPublic(body); const defs=body.tools.filter(d=>d.function.name.startsWith("mcp_")); assert.equal(defs.length,modelSession ? 1 : 0);
        if (!modelSession) return []; alias=defs[0].function.name; assert.match(defs[0].function.description,/read_fact/); return [toolCall(alias,1,{})];
      }}),
      ...(modelSession?[completion({content:"Read the fact.",expect:body=>{assertPublic(body);assert.match(body.messages.at(-1).content,/Fact \[redacted\] \[redacted\]/);}})]:[]),
    ],async()=>{
      await accept(ids,action(ids.lead,"Use only this seat’s allowed read."));
      const ledger=await rows("select tool,status,output,error,args from tool_calls where workspace_id=$1",[ids.workspace]);
      assert.equal(ledger.length,modelSession?1:0); assertPublic(ledger); assertPublic(await getReply(ids));
      assert.equal(wires.slice(before).filter(m=>m==="tools/call").length,modelSession?1:0);
      assert.equal(wires.slice(before).filter(m=>m==="initialize").length,modelSession?2:0);
    });
  }
  for (const mode of ["replaceCredential","riskChanged","ended","disableLoop","pausedSeat","demoteFromRoster"]) {
    const ids=await workspace(true), before=wires.length; let alias;
    await testCase("model-selected session rejects changed authority or uncertain response: "+mode,[
      completion({expect:async body=>{
        assertPublic(body); alias=body.tools.find(d=>d.function.name.startsWith("mcp_")).function.name;
        if(mode==="replaceCredential"){
          await rows("delete from credentials where workspace_id=$1",[ids.workspace]);
          await rows("insert into credentials(workspace_id,label,envelope) values ($1,$2,$3)",[ids.workspace,cfg.credential,encryptSecret(secret,syntheticVaultKey)]);
        } else if(mode==="disableLoop") await rows("update agents set capabilities=jsonb_set(capabilities,'{toolLoop}','false') where id=$1 and workspace_id=$2",[ids.lead,ids.workspace]);
        else if(mode==="pausedSeat") await rows("update agents set status='PAUSED' where id=$1 and workspace_id=$2",[ids.lead,ids.workspace]);
        else if(mode==="demoteFromRoster") await rows("update agents set capabilities=jsonb_set(capabilities,'{mcpServers}',$1::jsonb) where id=$2 and workspace_id=$3",[JSON.stringify([...["a","b","c"].map(name=>({...cfg,name})),{...cfg,modelSession:true}]),ids.lead,ids.workspace]);
        else routeMode=mode;
      },tools:()=>[toolCall(alias,1,{})]}),
      ...(mode==="ended"?[completion({tools:()=>[toolCall(alias,2,{})]})]:[]),
      completion({content:"No confirmed fact.",expect:body=>{assertPublic(body);assert.ok(body.messages.some(m=>m.role==="tool"));}}),
    ],async()=>{
      try {
        await accept(ids,action(ids.lead,"Read the fixture if still permitted."));
        const recent=wires.slice(before);
        assert.equal(recent.filter(m=>m==="tools/call").length,mode==="ended"?1:0);
        assert.equal(recent.filter(m=>m==="initialize").length,["ended","riskChanged"].includes(mode)?2:1);
        const ledger=await rows("select status,output,error from tool_calls where workspace_id=$1",[ids.workspace]);
        if(mode==="ended") assert.deepEqual(ledger.map(x=>x.status),["FAILED"]);
        if(mode==="riskChanged") assert.deepEqual(ledger.map(x=>x.status),["APPROVAL_REQUIRED"]);
        assertPublic(ledger); assertPublic(await getReply(ids));
      } finally { routeMode="normal"; }
    });
  }
  assert.deepEqual(errors,[]);
}
