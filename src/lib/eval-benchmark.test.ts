import {test} from "node:test";
import assert from "node:assert/strict";
import { benchmarkCaseId, benchmarkContextId } from "./eval-benchmark.ts";
import { compareSuiteBenchmarks } from "./suite-history.ts";

const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const task={id:id(1),prompt:"synthetic private prompt",expected:"synthetic expected fragment"};
const next={...task,id:id(2),prompt:"second prompt"};
const cases={workspaceId:id(3),suiteId:id(4),taskIds:[task.id,next.id],callCeiling:2,tasks:[task,next]};
const context={workspaceId:id(3),agentId:id(5),agentVersionId:id(6),system:"synthetic private instructions",maxTokens:300,
  profile:{name:"fixture",model:"fixture-v1",configured:true,modelPinned:true},revision:id(7)};
test("case snapshot follows ordered execution, marks unavailable cases and excludes names and answers",()=>{
  const fingerprint=benchmarkCaseId(cases);
  assert.match(fingerprint??"",/^[a-f0-9]{64}$/); assert.equal(benchmarkCaseId({...cases,tasks:[next,task]}),fingerprint);
  for (const changed of [{taskIds:[next.id,task.id]}, {tasks:[task]}, {tasks:[{...task,expected:"changed"},next]},
    {tasks:[{...task,prompt:"changed"},next]}, {callCeiling:1}, {suiteId:id(8)}]) {
    assert.notEqual(benchmarkCaseId({...cases,...changed}),fingerprint);
  }
  assert.equal(benchmarkCaseId({...cases,tasks:[task,task]}),null);
  assert.equal(benchmarkCaseId({...cases,tasks:[{...task,prompt:"x".repeat(4001)},next]}),null);
  assert.equal(benchmarkCaseId({...cases,taskIds:[task.id,task.id]}),null);
});
test("only a pinned externally versioned execution context is comparable; no endpoint or key is consumed",()=>{
  const fingerprint=benchmarkContextId(context);
  assert.match(fingerprint??"",/^[a-f0-9]{64}$/);
  for (const patch of [{model:"fixture-v2"},{name:"other-fixture"}]) assert.notEqual(benchmarkContextId({...context,profile:{...context.profile,...patch}}),fingerprint);
  for (const patch of [{revision:id(8)},{system:"different"},{agentVersionId:id(9)},{maxTokens:301}]) assert.notEqual(benchmarkContextId({...context,...patch}),fingerprint);
  for(const patch of [{revision:undefined},{revision:"private-invalid"},{profile:{...context.profile,modelPinned:false}}]) assert.equal(benchmarkContextId({...context,...patch}),null);
  const extra={...context.profile,base:"https://private.invalid",key:"SYNTHETIC_SECRET"};
  assert.equal(benchmarkContextId({...context,profile:extra}),fingerprint);
});
test("a matching completed benchmark is distinct from unknown, changed or partially scored evidence",()=>{
  const a={benchmarkCaseId:benchmarkCaseId(cases),benchmarkContextId:benchmarkContextId(context),expectedTaskCount:2,availableTaskCount:2,
    passed:1,failed:1,errored:0,skipped:0,status:"COMPLETE"};
  assert.equal(compareSuiteBenchmarks(a,{...a,passed:0,failed:2}),"comparable");
  assert.equal(compareSuiteBenchmarks(a,{...a,benchmarkCaseId:"a".repeat(64)}),"different");
  assert.equal(compareSuiteBenchmarks(a,{...a,benchmarkContextId:"b".repeat(64)}),"different");
  assert.equal(compareSuiteBenchmarks(a,{...a,benchmarkContextId:null}),"unknown");
  assert.equal(compareSuiteBenchmarks(a,{...a,expectedTaskCount:3}),"incomplete");
});
