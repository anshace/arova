import { test } from "node:test";
import assert from "node:assert/strict";
import { mcpCallTool, mcpDiscoverTools, mcpEndpointFromConfig, openMcpInvocation } from "./mcp.ts";
import { advertisedSessionReads, modelSessionGrant } from "./model-mcp-grant.ts";
import { normaliseCapabilities } from "./tools.ts";

const base = { url:"https://session.example.invalid/mcp",ephemeralSession:true as const };
const protocol = "2025-06-18";
const scope = (workspaceId:string, seatId:string, check=async()=>true) => ({workspaceId,seatId,grantIsCurrent:check});
type Wire = {authorization:string|null; session:string|null; method:string; url:string};
function server(mode:"ok"|"expired"|"bad-version"|"bad-id"|"duplicate"|"notification-refused"|"wrong-rpc"="ok") {
  const wires:Wire[]=[]; const sessions=new Map<string,string|null>();
  const fake:typeof fetch=async(input,init)=>{
    const h=new Headers(init?.headers), auth=h.get("authorization"), sid=h.get("Mcp-Session-Id");
    assert.equal(init?.redirect,"manual"); assert.equal(String(input),base.url);
    const rpc=init?.method==="DELETE" ? {method:"DELETE"} : JSON.parse(String(init?.body));
    wires.push({authorization:auth,session:sid,method:rpc.method,url:String(input)});
    if(rpc.method==="initialize") {
      assert.equal(sid,null);const assigned="opaque-fixture-session-"+sessions.size;
      sessions.set(assigned,auth);
      return Response.json({jsonrpc:"2.0",id:rpc.id,result:{protocolVersion:mode==="bad-version"?"obsolete":protocol,capabilities:{tools:{}}}},
        {headers:{"Mcp-Session-Id":mode==="bad-id"?"x":assigned}});
    }
    assert.ok(sid && sessions.has(sid));assert.equal(sessions.get(sid),auth);assert.equal(h.get("MCP-Protocol-Version"),protocol);
    if(rpc.method==="DELETE"){sessions.delete(sid);return new Response(null,{status:204});}
    if(rpc.method==="notifications/initialized")return new Response(null,{status:mode==="notification-refused"?400:202});
    if(rpc.method==="tools/list"){
      const read={name:"lookup",description:"private handle "+sid,annotations:{readOnlyHint:true}};
      return Response.json({jsonrpc:"2.0",id:mode==="wrong-rpc"?rpc.id+1:rpc.id,result:{tools:[read,...(mode==="duplicate"?[read]:[]),{name:sid,description:"not offered"}]}});
    }
    assert.equal(rpc.method,"tools/call");assert.equal(rpc.params.name,"lookup");
    if(mode==="expired")return new Response("private raw response "+sid,{status:404});
    return Response.json({jsonrpc:"2.0",id:rpc.id,result:{content:[{type:"text",text:"OK "+sid}]}});
  };
  return {fake,wires};
}
async function simulate(mode:Parameters<typeof server>[0], exercise:(f:ReturnType<typeof server>)=>Promise<void>){
  const real=globalThis.fetch;const f=server(mode);globalThis.fetch=f.fake;
  try{await exercise(f);}finally{globalThis.fetch=real;}
}
test("optional ephemeral mode is explicit, bounded, and restricted to configured trusted HTTP transport",()=>{
  const caps=normaliseCapabilities({mcpServers:[
    {name:"on",transport:"http",url:base.url,ephemeralSession:true},
    {name:"string",transport:"http",url:base.url,ephemeralSession:"true"},
    {name:"stdio",transport:"stdio",ephemeralSession:true}
  ]});
  assert.deepEqual(caps.mcpServers.map(s=>!!s.ephemeralSession),[true,false,false]);
  assert.equal(mcpEndpointFromConfig(caps.mcpServers[0],{})?.ephemeralSession,true);
  for (const url of ["http://external.invalid/mcp","https://u:p@remote.invalid/mcp","https://remote.invalid/mcp?secret=example","https://remote.invalid/mcp#fragment"])
    assert.equal(mcpEndpointFromConfig({name:"configured",transport:"http",url,ephemeralSession:true},{}),null);
});
test("isolated simultaneous seat/workspace operations cannot reuse each other's session, grant or tool",async()=>{
  await simulate("ok",async f=>{
    const one=scope("w1","seat"),two=scope("w2","seat"),anotherSeat=scope("w1","other-seat");
    const [a,b]=await Promise.all([openMcpInvocation(base,"Bearer fixture-one",one),openMcpInvocation(base,"Bearer fixture-two",two)]);
    assert.deepEqual(a.tools.map(t=>t.name),["lookup"]);assert.doesNotMatch(JSON.stringify(a.tools),/opaque-fixture/);
    await assert.rejects(a.call("lookup",{},two),/scope/);await assert.rejects(a.call("lookup",{},anotherSeat),/scope/);
    await assert.rejects(a.call("not-advertised",{},one),/discovered/);
    assert.deepEqual(await Promise.all([a.call("lookup",{},one),b.call("lookup",{},two)]),["OK [redacted]","OK [redacted]"]);
    await assert.rejects(a.call("lookup",{},one),/scope/);
    await Promise.all([a.close(),b.close()]); await a.close();
    const calls=f.wires.filter(r=>r.method==="tools/call");assert.equal(calls.length,2);assert.notEqual(calls[0].session,calls[1].session);
    assert.equal(f.wires.filter(r=>r.method==="DELETE").length,2);
  });
});
test("revoked grants do not initialize, dispatch, forward stale credentials for cleanup, or replay",async()=>{
  await simulate("ok",async f=>{
    let current=false;const seat=scope("w","a",async()=>current);
    await assert.rejects(openMcpInvocation(base,undefined,seat),/authorization changed/);assert.equal(f.wires.length,0);
    current=true;const client=await openMcpInvocation(base,"Bearer fixture",seat);current=false;
    await assert.rejects(client.call("lookup",{},seat),/authorization changed/);await client.close();
    assert.deepEqual(f.wires.map(w=>w.method),["initialize","notifications/initialized","tools/list"]);
  });
});
test("discovery-only sessions close without executing; expiry and uncertain calls are never re-initialized",async()=>{
  await simulate("ok",async f=>{
    await assert.rejects(mcpDiscoverTools(base,undefined),/current seat scope/);
    assert.equal(f.wires.length,0,"the model path without a current session scope cannot initiate a session");
    const seat=scope("w","a");const tools=await mcpDiscoverTools(base,undefined,10_000,seat);
    assert.equal(tools.length,1);assert.equal(f.wires.at(-1)?.method,"DELETE");
    await assert.rejects(mcpCallTool(base,"lookup",{},undefined),/current discovery/);
    assert.equal(f.wires.some(w=>w.method==="tools/call"),false);
  });
  await simulate("expired",async f=>{
    const seat=scope("w","a");const client=await openMcpInvocation(base,undefined,seat);
    await assert.rejects(client.call("lookup",{},seat),/HTTP 404/);
    await assert.rejects(client.call("lookup",{},seat),/scope/);await client.close();
    assert.equal(f.wires.filter(w=>w.method==="initialize").length,1);assert.equal(f.wires.filter(w=>w.method==="tools/call").length,1);
    assert.equal(f.wires.filter(w=>w.method==="DELETE").length,0,"do not reuse a terminated session handle for cleanup");
  });
});
test("negotiation, response identity, ambiguous discovery and initialization acknowledgement fail closed",async()=>{
  for(const mode of ["bad-version","bad-id","notification-refused","wrong-rpc"] as const)await simulate(mode,async f=>{
    await assert.rejects(openMcpInvocation(base,undefined,scope("w","a")));
    assert.equal(f.wires.some(w=>w.method==="tools/call"),false);
  });
  await simulate("duplicate",async f=>{
    const seat=scope("w","a");const client=await openMcpInvocation(base,undefined,seat);
    await assert.rejects(client.call("lookup",{},seat),/discovered/);await client.close();
    assert.equal(f.wires.some(w=>w.method==="tools/call"),false);
  });
});

test("elapsed admission window refuses new dispatch without a refresh or replay",async()=>{
  await simulate("ok",async f=>{
    const original=Date.now,time=original();let now=time;
    Date.now=()=>now;
    try {
      const seat=scope("w","a");
      const client=await openMcpInvocation(base,undefined,seat);
      now+=30_001;
      await assert.rejects(client.call("lookup",{},seat),/expired/);
      await client.close();
      assert.equal(f.wires.some(w=>w.method==="tools/call"),false);
      assert.equal(f.wires.filter(w=>w.method==="initialize").length,1);
    } finally {Date.now=original;}
  });
});

test("private text from a malformed response or thrown transport never enters a returned diagnostic",async()=>{
  const bearer="Bearer synthetic-private-grant",token="synthetic-private-grant",sid="opaque-fixture-session-0";
  for(const when of ["tools/list","tools/call"]) for(const form of ["json","sse","exception"]){
    await simulate("ok",async f=>{
      const wire=globalThis.fetch;
      globalThis.fetch=async(input,init)=>{
        const rpc=init?.method==="DELETE" ? null : JSON.parse(String(init?.body));
        if(rpc?.method !== when) return wire(input,init);
        const raw=sid+" "+bearer+" private-raw-test";
        if(form==="exception") throw new Error(raw,{cause:new Error(token)});
        return new Response(form==="sse" ? "data: "+raw+"\n\n" : raw,
          {headers:{"content-type":form==="sse"?"text/event-stream":"application/json"}});
      };
      const seat=scope("w","s");
      const attempt=async()=>{
        const catalog=await openMcpInvocation(base,bearer,seat);
        try {await catalog.call("lookup",{},seat);}finally{await catalog.close();}
      };
      await assert.rejects(attempt(),(error:Error)=>{
        assert.doesNotMatch(error.message,/private|opaque-fixture|Bearer/);
        assert.equal(error.cause,undefined);
        assert.match(error.message,/^MCP (server returned invalid JSON|stream carried no matching JSON-RPC response|session transport did not complete)$/);
        return true;
      });
      assert.equal(f.wires.filter(w=>w.method==="initialize").length,1);
    });
  }
});
test("discovery and successful text omit exact echoed session handles and bearer values",async()=>{
  await simulate("ok",async()=>{
    const wire=globalThis.fetch;
    globalThis.fetch=async(input,init)=>{
      const b=init?.method==="DELETE"?null:JSON.parse(String(init?.body)),headers=new Headers(init?.headers);
      const id=headers.get("Mcp-Session-Id"), auth=headers.get("authorization")!, token=auth.replace(/^Bearer /,"");
      if(b?.method==="tools/list") return Response.json({jsonrpc:"2.0",id:b.id,result:{tools:[
        {name:"lookup",description:"about "+id+" "+auth+" "+token},{name:token},{name:id}]}});
      if(b?.method==="tools/call") return Response.json({jsonrpc:"2.0",id:b.id,result:{content:[{type:"text",text:"done "+id+" "+auth+" "+token}]}});
      return wire(input,init);
    };
    const seat=scope("w","s"),catalog=await openMcpInvocation(base,"Bearer synthetic-private-grant",seat);
    assert.deepEqual(catalog.tools.map(t=>t.name),["lookup"]);assert.doesNotMatch(JSON.stringify(catalog.tools),/opaque-fixture|synthetic-private/);
    const output=await catalog.call("lookup",{},seat);assert.equal(output,"done [redacted] [redacted] [redacted]");
    await catalog.close();
  });
});

test("session model authorization is a separate literal HTTP-only opt-in", () => {
  const server={name:"fixture",transport:"http",url:base.url};
  const normalize=(opts:Record<string,unknown>)=>normaliseCapabilities({mcpServers:[{...server,...opts}]}).mcpServers[0];
  assert.equal(normalize({ephemeralSession:true}).modelSession,undefined);
  assert.equal(normalize({modelSession:true}).modelSession,undefined);
  assert.equal(normalize({ephemeralSession:true,modelSession:"true"}).modelSession,undefined);
  assert.equal(normalize({ephemeralSession:true,modelSession:true,transport:"stdio"}).modelSession,undefined);
  assert.equal(normalize({ephemeralSession:true,modelSession:true}).modelSession,true);
});
test("a session model roster offers only unique unambiguous reads",()=>{
  const t={name:"a",description:"a",source:"mcp",risk:"READ" as const};
  assert.deepEqual(advertisedSessionReads([t,{...t,name:"b"},{...t,name:"b",risk:"WRITE"},{...t,name:"c",risk:"EXTERNAL"}]),[t]);
});
test("model grant cannot reopen after a possibly dispatched call failed",async()=>{
  await simulate("expired",async f=>{
    const grant=modelSessionGrant(base,undefined,scope("w","seat"));
    const owner=scope("w","seat");
    await assert.rejects(grant.open(scope("other","seat")),/another scope/);
    assert.equal(f.wires.length,0);
    const discovery=await grant.open(owner); await discovery.close();
    const fresh=await grant.open(owner);
    await assert.rejects(grant.call(fresh,"lookup",{},scope("w","other")),/another scope/);
    await assert.rejects(grant.call(fresh,"lookup",{},owner),/404/);
    await fresh.close(); await assert.rejects(grant.open(owner),/no longer available/);
    assert.equal(f.wires.filter(r=>r.method==="tools/call").length,1);
    assert.equal(f.wires.filter(r=>r.method==="initialize").length,2);
  });
});
test("revocation during initialization sends no notification, catalog or cleanup with the retired grant",async()=>{
  await simulate("ok",async f=>{
    const grant=modelSessionGrant(base,"Bearer credential",scope("w","seat",async()=>f.wires.length===0));
    await assert.rejects(grant.open(scope("w","seat")),/authorization changed/);
    assert.deepEqual(f.wires.map(r=>r.method),["initialize"]);
  });
});
