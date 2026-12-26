import {test} from "node:test";
import assert from "node:assert/strict";
import {loadProfiles,requestCompletion} from "./model-gateway.ts";
test("durable routine transport refuses before POST and never blindly retries uncertain delivery",async()=>{
  const key="ROUTINE_FIXTURE_API_KEY", prev=process.env[key];
  try{
    process.env[key]="synthetic-test-only";
    const profile=loadProfiles({PROVIDERS:"routine_fixture",ROUTINE_FIXTURE_BASE_URL:"https://fixture.invalid/v1",ROUTINE_FIXTURE_MODEL:"fixture",ROUTINE_FIXTURE_API_KEY:"synthetic-test-only"}).find(p=>p.name==="routine_fixture")!;
    for(const mode of ["stop","network","503"]){
      let sent=0,admitted=0;
      await assert.rejects(requestCompletion({profile,messages:[{role:"user",content:"synthetic"}],stream:false,
        admitTransport:async kind=>{assert.equal(kind,"completion");admitted++;return mode!=="stop";},
        fetchImpl:async()=>{sent++;if(mode==="network")throw Error("Synthetic lost ACK");return new Response("",{status:503});}}));
      assert.equal(admitted,1,mode);assert.equal(sent,mode==="stop"?0:1,mode);
    }
  }finally{if(prev===undefined)delete process.env[key];else process.env[key]=prev;}
});
