import test from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { historyRequest, readConversation, SCAN_SIZE, RECORD_CHUNK } from "./conversation-history.ts";
const A="21000000-0000-4000-8000-000000000001", S="21000000-0000-4000-8000-000000000002", C="21000000-0000-4000-8000-000000000003";
test("history search validates exact scope, literal terms and bounded record offset",()=>{
 for(const input of [{q:"x"},{q:"x".repeat(161)},{recordId:C,offset:"-1"},{q:"hi",recordId:C},{q:"hi",beforeId:"bad"}] as Record<string,string>[])assert.equal(historyRequest(new URLSearchParams({kind:"seat",subjectId:S,...input})).success,false);
 assert.equal(historyRequest(new URLSearchParams({kind:"team",subjectId:S,q:"_%"})).success,true);
});
test("cursor advances by scanned rows, even if a bounded page has no matches",async()=>{
 let bound:unknown[]=[];const rows=Array.from({length:SCAN_SIZE+1},(_,i)=>({id:String(i),snippet:i===SCAN_SIZE?"next window":null}));
 const reader={execute:async(q:SQL)=>{bound=new PgDialect().sqlToQuery(q).params;return {rows};}};
 let r=await readConversation(reader,A,{kind:"team",subjectId:S,q:"%_",beforeId:C});
 assert.deepEqual(r,{matches:[],scanned:SCAN_SIZE,next:String(SCAN_SIZE-1)});
 assert.ok(bound.includes(A));assert.ok(bound.includes(S));assert.ok(bound.includes(C));assert.ok(bound.includes("%_"));assert.ok(bound.includes(SCAN_SIZE+1));
 r=await readConversation({execute:async()=>({rows:[{id:C,text:"x",more:true}]})},A,{kind:"seat",subjectId:S,recordId:C,offset:0});
 assert.equal("record" in r&&r.record?.nextOffset,RECORD_CHUNK);
});
