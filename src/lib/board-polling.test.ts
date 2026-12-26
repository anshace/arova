import assert from "node:assert/strict";
import test from "node:test";
import { boardPollDelay, startBoardPolling } from "./board-polling.ts";
const now=Date.UTC(2026,11,25,18),stamp=(age:number)=>new Date(now-age).toISOString();
test("reads recent work quickly, uncertain marks slowly, terminal records never",()=>{
 const run={status:"RUNNING",startedAt:stamp(12000)}, routine={lastStatus:"RUNNING",lastRunAt:stamp(900000)};
 assert.equal(boardPollDelay([run],[routine],now),5000);
 assert.equal(boardPollDelay([{...run,longRunning:true}],[routine],now),60000);
 assert.equal(boardPollDelay([{...run,startedAt:stamp(900000)}],[],now),60000);
 assert.equal(boardPollDelay([],[{lastStatus:"RUNNING",lastRunAt:null}],now),60000);
 assert.equal(boardPollDelay([],[{...routine,lastRunAt:stamp(0)}],now),5000);
 assert.equal(boardPollDelay([{...run,status:"COMPLETED"}],[{...routine,lastStatus:"FAILED"}],now),null);
});
test("single active timer or read, visibility return refreshes, cleanup never resurrects old loop",async()=>{
 let visible=true,reads=0,listen:(()=>void)|null=null,done:(()=>void)|null=null;
 const timers=new Set<()=>void>();
 const close=startBoardPolling(5000,{visible:()=>visible,listen:cb=>{listen=cb;return()=>{listen=null};},later:(cb,ms)=>{assert.equal(ms,5000);timers.add(cb);return()=>{timers.delete(cb);};},refresh:()=>{reads++;return new Promise<void>(r=>{done=r;});}});
 assert.equal(timers.size,1);visible=false;listen!();assert.equal(timers.size,0);
 visible=true;listen!();listen!();assert.equal(reads,1);assert.equal(timers.size,0);
 done!();await Promise.resolve();assert.equal(timers.size,1);[...timers][0]();assert.equal(reads,2);
 close();done!();await Promise.resolve();assert.equal(timers.size,0);assert.equal(listen,null);
});
