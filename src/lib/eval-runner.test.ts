import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const moduleUrl = (source: string) => "data:text/javascript," + encodeURIComponent(source);
const runner = new URL("./eval-runner.ts", import.meta.url).href;
const gateway = new URL("./model-gateway.ts", import.meta.url).href;
const scorer = new URL("./evals.ts", import.meta.url).href;
const suite = new URL("./suite.ts", import.meta.url).href;
const stateModule = moduleUrl("export const state = { trace: [], requests: 0, usage: [], persists: [] }; export function reset(){state.trace=[];state.requests=0;state.usage=[];state.persists=[];}");
const shared = `import { state } from ${JSON.stringify(stateModule)}; const mode=()=>process.env.EVAL_RUNNER_FIXTURE_MODE;`;
const fakeModules = {
  "@/db/schema": moduleUrl("export const agents={},evalTasks={},runs={id:'id'};"),
  "@/db": moduleUrl(shared + `
    export const db={insert(){return {values(){return {returning:async()=>{
      state.trace.push('start');
      if(mode()==='start-error')throw new Error('PRIVATE_START_ERROR');
      return [{id:'fixture-run'}];
    }}}}}};
  `),
  "@/lib/budget": moduleUrl(shared + `
    export const num=(value,fallback)=>value===undefined?fallback:Number(value);
    export async function overQuota(){state.trace.push('budget');if(mode()==='quota-error')throw new Error('PRIVATE_QUOTA_ERROR');return mode()==='quota';}
    export async function recordUsage(workspace,profile,input,output,exact){
      state.trace.push('usage');state.usage.push({input,output,exact});
      if(mode()==='usage-error')throw new Error('PRIVATE_USAGE_ERROR');
    }
  `),
  "@/lib/versions-drizzle": moduleUrl("export async function ensureAgentVersion(){return 'fixture-version';}"),
  "@/lib/eval-evidence": moduleUrl(shared + `
    export class EvalEvidencePersistenceError extends Error{
      constructor(phase='finish'){super(phase==='start'?'The eval run could not be started. No model call was attempted.':'Eval evidence could not be confirmed. No scored verdict is being returned.');this.name='EvalEvidencePersistenceError';}
    }
    export async function persistEvalEvidence(_db,input){
      state.trace.push('persist');state.persists.push({status:input.status,detail:input.detail});
      if(mode()==='persist-error')throw new EvalEvidencePersistenceError();
      if(mode()==='cancelled'||mode()==='cancelled-skip')return {kind:'not-running'};
      return {kind:'recorded',row:{id:'fixture-result',status:input.status,score:input.status==='PASS'?1:0,detail:input.detail,durationMs:input.durationMs}};
    }
  `),
  "@/lib/model-gateway": moduleUrl(shared + `
    export {receiveUnaryCompletion,estimateTokens} from ${JSON.stringify(gateway)};
    export async function requestCompletion(){
      state.trace.push('request');state.requests++;
      if(mode()==='reject')throw new Error('PRIVATE_PROVIDER_ERROR');
      if(mode()==='unreadable')return new Response('unreadable fixture body');
      const content=mode()==='empty'?'':mode()==='fail'?'Different text':'expected fragment';
      return new Response(JSON.stringify({choices:[{message:{content}}],usage:{prompt_tokens:11,completion_tokens:3}}));
    }
  `),
  "@/lib/evals": scorer,
  "@/lib/tools": moduleUrl(shared + `export function normaliseCapabilities(){if(mode()==='prep-error')throw new Error('PRIVATE_PREP_ERROR');return{};} export function tokenBudgetFor(){return 100;}`),
};
const loader = moduleUrl(`const mapping=${JSON.stringify(fakeModules)}; export function resolve(specifier,context,next){return Object.hasOwn(mapping,specifier)?{url:mapping[specifier],shortCircuit:true}:next(specifier,context);}`);
const preload = moduleUrl(`import {register} from 'node:module'; register(${JSON.stringify(loader)});`);
const modes = ["pass","fail","reject","empty","unreadable","usage-error","persist-error","cancelled","cancelled-skip","quota","quota-error","prep-error","start-error"] as const;
type Mode = typeof modes[number];
type FixtureResult = {
  result?: { id: string; status: string; detail: string; outcome: { status: string; called: boolean; halt?: boolean } };
  error?: { name: string; message: string };
  state: { trace: string[]; requests: number; usage: {input:number;output:number;exact:boolean}[]; persists: {status:string;detail:string}[] };
};

function runFixture(): Record<Mode, FixtureResult> {
  const cwd = mkdtempSync(join(tmpdir(), "arova-eval-runner-fixture-"));
  try {
    const source = `
      import {executeEvalTask} from ${JSON.stringify(runner)};
      import {runSuiteTasks} from ${JSON.stringify(suite)};
      import {state,reset} from ${JSON.stringify(stateModule)};
      const results={};
      for(const mode of ${JSON.stringify(modes)}) {
        reset();
        process.env.EVAL_RUNNER_FIXTURE_MODE=mode;
        const input={workspaceId:'fixture-w',task:{id:'fixture-task',name:'Fixture task',prompt:'Fixture prompt',expected:'expected fragment'},
          agent:{id:'fixture-agent',capabilities:{}},profile:{name:mode==='cancelled-skip'?'local':'fixture',label:'Fixture model',configured:mode!=='cancelled-skip'},system:'Fixture system'};
        let outcome;
        try {
          if(mode==='persist-error'){
            // The real suite loop must propagate the failure; it must not replay the provider
            // or count a synthetic pass/cancel if terminal evidence is not acknowledged.
            await runSuiteTasks([1,2],2,async()=> (await executeEvalTask(input)).outcome);
            outcome={error:{name:'Fixture failure',message:'suite did not propagate persistence failure'}};
          } else outcome={result:await executeEvalTask(input)};
        } catch(error){outcome={error:{name:error.name,message:error.message}};}
        results[mode]={...outcome,state:structuredClone(state)};
      }
      console.log(JSON.stringify(results));
    `;
    const systemRoot = process.platform === "win32" && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
    const env: NodeJS.ProcessEnv = { ...systemRoot, NODE_ENV: "test" };
    const result = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", preload, "--input-type=module", "-e", source], { cwd, env, encoding: "utf8", timeout: 30_000 });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_(?:START|PROVIDER|QUOTA|USAGE|PREP)_ERROR/);
    return JSON.parse(result.stdout) as Record<Mode, FixtureResult>;
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

test("actual offline eval runner records response usage before terminal evidence and never replays after persistence failure", () => {
  const f = runFixture();
  for (const mode of ["pass","fail"] as const) {
    const row = f[mode];
    assert.equal(row.result?.status, mode.toUpperCase());
    assert.deepEqual(row.state.trace, ["start","budget","request","usage","persist"]);
    assert.equal(row.state.requests, 1);
    assert.deepEqual(row.state.usage, [{ input: 11, output: 3, exact: true }]);
    assert.equal(row.state.persists.length, 1);
    assert.equal(row.result?.outcome.called, true);
  }
  const persistence = f["persist-error"];
  assert.equal(persistence.error?.name, "EvalEvidencePersistenceError");
  assert.match(persistence.error?.message ?? "", /could not be confirmed/i);
  assert.equal(persistence.state.requests, 1);
  assert.equal(persistence.state.usage.length, 1);
  assert.equal(persistence.state.persists.length, 1, "suite aborts without replay or second terminal attempt");
  assert.equal(persistence.result, undefined);
  assert.equal(f["start-error"].error?.name, "EvalEvidencePersistenceError");
  assert.equal(f["start-error"].state.requests, 0);
  assert.equal(f["start-error"].state.persists.length, 0);
});

test("actual offline eval runner distinguishes no confirmed response, accounted empty replies and usage errors", () => {
  const f = runFixture();
  const rejected = f.reject;
  assert.equal(rejected.result?.status, "ERROR");
  assert.deepEqual(rejected.result?.outcome, { status: "ERROR", called: false, halt: true });
  assert.equal(rejected.state.requests, 1);
  assert.equal(rejected.state.usage.length, 0);
  assert.match(rejected.result?.detail ?? "", /usage is unconfirmed/);
  for (const mode of ["empty","unreadable"] as const) {
    const row = f[mode];
    assert.equal(row.result?.status, "ERROR");
    assert.equal(row.result?.outcome.called, true);
    assert.equal(row.state.usage.length, 1, "account for observed response even without scorable text");
    assert.match(row.result?.detail ?? "", /usage was recorded/);
  }
  assert.equal(f.unreadable.state.usage[0].exact, false);
  assert.equal(f.empty.state.usage[0].exact, true);
  assert.deepEqual(f["usage-error"].result?.outcome, { status: "ERROR", called: true, halt: true });
  assert.equal(f["usage-error"].state.usage.length, 1, "no retry of ambiguous accounting failure");
  assert.match(f["usage-error"].result?.detail ?? "", /usage evidence could not be confirmed/);
  for (const mode of ["quota-error","prep-error"] as const) {
    assert.deepEqual(f[mode].result?.outcome, { status: "ERROR", called: false, halt: true });
    assert.equal(f[mode].state.requests, 0);
  }
  assert.deepEqual(f.quota.result?.outcome, { status: "SKIPPED", called: false, halt: true });
});

test("actual offline eval runner preserves unscored cancelled attempts and real call evidence", () => {
  const f = runFixture();
  for (const mode of ["cancelled","cancelled-skip"] as const) {
    assert.equal(f[mode].result?.id, "");
    assert.equal(f[mode].result?.status, "SKIPPED");
    assert.match(f[mode].result?.detail ?? "", /no longer running.*No new verdict/);
    assert.deepEqual(f[mode].result?.outcome, { status: "SKIPPED", called: mode === "cancelled", halt: true });
    assert.equal(f[mode].state.usage.length, mode === "cancelled" ? 1 : 0);
  }
});
