import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { selectVerifiedSlackConnection, SLACK_CONNECTION_CANDIDATE_LIMIT } from "./slack-connection-selection.ts";

const now = 1_800_000_000_000, at = String(Math.floor(now / 1000));
const body = '{\n "team_id":"T-fixture", "event_id":"E-fixture", "event":{"type":"app_mention","text":"<@U1> café ⚓","user":"U-fixture","channel":"C-fixture"}\n}';
const makeHeaders = (secret: string, signedBody=body, timestamp=at) => ({ timestamp, signature: "v0=" + createHmac("sha256",secret).update("v0:"+timestamp+":").update(Buffer.from(signedBody,"utf8")).digest("hex") });
const first = {id:"fixture-one",enabled:true,secret:"fixture-signing-one"};
const second = {id:"fixture-two",enabled:true,secret:"fixture-signing-two"};
const read = (c:typeof first) => c.secret;

test("a shared provider workspace can resolve the independently verified second connection",()=>{
  const a=selectVerifiedSlackConnection([first,second],makeHeaders(first.secret),body,now,read);
  const b=selectVerifiedSlackConnection([first,second],makeHeaders(second.secret),body,now,read);
  assert.equal(a?.id,first.id);assert.equal(b?.id,second.id);
  assert.equal(selectVerifiedSlackConnection([first,second],makeHeaders("wrong-fixture-secret"),body,now,read),null);
  assert.equal(selectVerifiedSlackConnection([first,second],makeHeaders(second.secret),body+" ",now,read),null);
  assert.equal(selectVerifiedSlackConnection([first,second],makeHeaders(second.secret,body,String(Number(at)-600)),body,now,read),null);
});

test("duplicate verified mappings are ambiguous even when an earlier candidate verifies",()=>{
  let reads=0;
  const duplicate={...second,id:"fixture-duplicate"};
  const result=selectVerifiedSlackConnection([first,second,duplicate],makeHeaders(second.secret),body,now,c=>{reads++;return c.secret});
  assert.equal(result,null);assert.equal(reads,3,"must check every bounded enabled mapping before deciding");
  assert.equal(selectVerifiedSlackConnection([{...first,enabled:false},second],makeHeaders(first.secret),body,now,read),null);
});

test("overflow fails closed without trying a subset; unreadable or invalid secrets cannot authenticate",()=>{
  let reads=0;
  const tooMany=[second,...Array.from({length:SLACK_CONNECTION_CANDIDATE_LIMIT},(_,i)=>({id:"fixture-"+i,enabled:true,secret:"wrong-fixture-"+i}))];
  assert.equal(selectVerifiedSlackConnection(tooMany,makeHeaders(second.secret),body,now,c=>{reads++;return c.secret}),null);
  assert.equal(reads,0);
  const unreadable={...first,id:"fixture-unreadable"};
  assert.equal(selectVerifiedSlackConnection([unreadable,second],makeHeaders(second.secret),body,now,c=>{if(c===unreadable)throw Error("synthetic unreadable envelope");return c.secret})?.id,second.id);
  assert.equal(selectVerifiedSlackConnection([first],makeHeaders(first.secret),body,now,()=>null),null);
});
