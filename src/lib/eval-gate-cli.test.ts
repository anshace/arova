import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EvalGateReport } from "./eval-gate-report.ts";

const script = fileURLToPath(new URL("../../scripts/eval-gate.ts", import.meta.url));
const suiteRunner = new URL("./suite.ts", import.meta.url).href;
const moduleUrl = (source: string) => "data:text/javascript," + encodeURIComponent(source);

/**
 * Intercept only the subprocess's application imports. The real CLI, dotenv and pure suite runner
 * execute; query/runner fixtures replace DB and providers without reading any real configuration.
 */
const fixtureModules = {
  "drizzle-orm": "export const eq=(a,b)=>({a,b}); export const and=(...conditions)=>conditions;",
  "@/db/schema": "export const agents={id:'agent'}; export const evalTasks={id:'task'}; export const evalSuites={id:'suite',name:'suiteName'}; export const suiteRuns={id:'history'};",
  "@/db": `
    const mode = process.env.EVAL_GATE_FIXTURE_MODE;
    const expected = mode === 'halt-partial' ? ['first', 'second', 'third'] : ['first', 'second'];
    const tasks = mode === 'deleted' ? [{id:'first'}] : expected.map(id=>({id}));
    const first = {id:'s',name:'Fixture suite',agentId:'a',workspaceId:'w',taskIds:expected,callCeiling:mode==='ceiling'?1:expected.length};
    const suites = mode === 'empty' ? [] : mode === 'runtime-error' ? [first,{...first,id:'second',name:'Second fixture suite',workspaceId:'w2'}] : [first];
    const rows = {suite:suites, agent:[{id:'a',provider:'fixture'}], task:tasks};
    export const db = {
      select(){ return { from(table){ return { where(condition){
        if (!(table.id in rows)) throw new Error('Unexpected fixture query');
        if (mode==='query-error' && table.id==='suite') throw new Error('PRIVATE_FIXTURE_PROVIDER_DETAIL');
        let resultRows=rows[table.id];
        if(table.id==='suite'&&condition&&condition.a==='suiteName')resultRows=resultRows.filter(r=>r.name===condition.b);
        const result=Promise.resolve(resultRows);
        result.limit=async n=>resultRows.slice(0,n);
        return result;
      } }; } }; },
      insert(table){if(table.id!=='history')throw new Error('Unexpected fixture insert');return{values:row=>{
        if(row.trigger!=='ci')throw new Error('Missing CI history trigger');
        if(!process.argv.includes('--json')) {
          console.log('fixture-history:'+row.status+':'+[row.passed,row.failed,row.skipped,row.errored,row.modelCalls].join(','));
          console.log('fixture-evidence:'+ [row.expectedTaskCount,row.availableTaskCount,row.gateThreshold,row.gateRequireComplete,row.gateVerdict].join(','));
        }
        return {returning:async selection=>{
          if(selection.id!=='history')throw new Error('Wrong history ID projection');
          return mode==='no-ack'?[]:[{id:'fixture-history-'+row.suiteId}];
        }};
      }};}
    };
  `,
  "@/lib/eval-benchmark": new URL("./eval-benchmark.ts", import.meta.url).href,
  "@/lib/suite-context": "export async function captureSuiteContext(){return {benchmarkContextId:null,agentVersionId:undefined}}",
  "@/lib/suite": suiteRunner,
  "@/lib/eval-runner": `
    export async function executeEvalTask({task}) {
      const mode=process.env.EVAL_GATE_FIXTURE_MODE;
      if(mode==='skipped')throw new Error('Skipped fixture must never call a model');
      if(mode==='halt-error') {
        if(task.id!=='first')throw new Error('Unexpected dispatch after halt');
        return {outcome:{status:'ERROR',called:false,halt:true}};
      }
      if(mode==='halt-partial'&&task.id!=='first') {
        if(task.id!=='second')throw new Error('Unexpected dispatch after halt');
        return {outcome:{status:'ERROR',called:false,halt:true}};
      }
      const status=mode==='unscored'?'ERROR':mode==='partial'&&task.id==='second'?'ERROR':mode==='failed'&&task.id==='second'?'FAIL':'PASS';
      return {outcome:{status,called:true}};
    }
  `,
  "@/lib/board-core": "export async function systemPromptFor(workspaceId){ if(process.env.EVAL_GATE_FIXTURE_MODE==='runtime-error'&&workspaceId==='w2') throw new Error('PRIVATE_FIXTURE_PROVIDER_DETAIL'); return 'fixture instructions'; }",
  "@/lib/model-gateway": "export function loadProfiles(){return []} export function resolveForAgent(){return {name:'fixture',configured:process.env.EVAL_GATE_FIXTURE_MODE!=='skipped'};}",
};
const mapping = Object.fromEntries(Object.entries(fixtureModules).map(([name, value]) => [name, name === "@/lib/suite" || name === "@/lib/eval-benchmark" ? value : moduleUrl(value)]));
const loader = moduleUrl(`const mapping=${JSON.stringify(mapping)}; export function resolve(specifier,context,next){return Object.hasOwn(mapping,specifier)?{url:mapping[specifier],shortCircuit:true}:next(specifier,context);}`);
const preload = moduleUrl(`import {register} from 'node:module'; register(${JSON.stringify(loader)});`);

function run(args: string[], mode?: string, threshold?: string) {
  const cwd = mkdtempSync(join(tmpdir(), "arova-eval-gate-fixture-"));
  try {
    const systemRoot = process.platform === "win32" && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
    const env: NodeJS.ProcessEnv = { ...systemRoot, NODE_ENV: "test", ...(mode ? { EVAL_GATE_FIXTURE_MODE: mode } : {}), ...(threshold !== undefined ? { EVAL_GATE_MIN_PASS: threshold } : {}) };
    return spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", ...(mode ? ["--import", preload] : []), script, ...args], { cwd, env, encoding: "utf8", timeout: 30_000 });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

test("actual eval-gate help and invalid options/settings complete without resolving a DB", () => {
  const help = run(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--require-complete/);
  for (const args of [["--suite"], ["--unknown"], ["--suite", "--require-complete"]]) {
    const bad = run(args);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /eval-gate:/);
    assert.doesNotMatch(bad.stderr, /DATABASE_URL|Cannot find/);
    assert.equal(bad.stdout, "");
  }
  const threshold = run([], undefined, "SYNTHETIC_BAD_VALUE");
  assert.equal(threshold.status, 2);
  assert.match(threshold.stderr, /finite fraction/);
  assert.doesNotMatch(threshold.stderr, /SYNTHETIC_BAD_VALUE|DATABASE_URL/);
});

test("actual eval-gate fixture preserves explicit skip and no-suite default while strict mode fails", () => {
  for (const mode of ["empty", "skipped"]) {
    const relaxed = run([], mode);
    assert.equal(relaxed.status, 0);
    assert.match(relaxed.stdout, /NO_EVIDENCE/);
    assert.doesNotMatch(relaxed.stdout, /→ PASS/);
    const strict = run(["--require-complete"], mode);
    assert.equal(strict.status, 1);
    assert.doesNotMatch(strict.stdout, /→ PASS/);
    if (mode === "skipped") {
      assert.match(strict.stdout, /fixture-history:SKIPPED:0,0,2,0,0/);
      assert.match(relaxed.stdout, /fixture-evidence:2,2,0\.9,false,NO_EVIDENCE/);
      assert.match(strict.stdout, /fixture-evidence:2,2,0\.9,true,FAIL/);
    }
  }
  const missing = run(["--suite", "Unknown fixture suite", "--require-complete"], "complete");
  assert.equal(missing.status, 2);
  assert.doesNotMatch(missing.stdout, /fixture-history/);
});

test("actual eval-gate fixture separates partial measured rate from complete verified coverage", () => {
  const full = run(["--require-complete", "--suite", "Fixture suite"], "complete");
  assert.equal(full.status, 0);
  assert.match(full.stdout, /fixture-history:COMPLETE:2,0,0,0,2/);
  assert.match(full.stdout, /fixture-evidence:2,2,0\.9,true,PASS/);
  assert.match(full.stdout, /coverage 2\/2 scored.*evidence complete → PASS/);
  const zero = run(["--require-complete"], "complete", "0");
  assert.equal(zero.status, 0);
  assert.match(zero.stdout, /fixture-evidence:2,2,0,true,PASS/);
  for (const mode of ["partial", "ceiling", "deleted"]) {
    const relaxed = run([], mode);
    assert.equal(relaxed.status, 0);
    assert.match(relaxed.stdout, /coverage 1\/2 scored.*evidence partial → PARTIAL/);
    assert.doesNotMatch(relaxed.stdout, /→ PASS/);
    const strict = run(["--require-complete"], mode);
    assert.equal(strict.status, 1);
    assert.match(strict.stdout, /coverage 1\/2 scored.*evidence partial → FAIL/);
    assert.match(strict.stdout, /fixture-history:/);
    const available = mode === "deleted" ? 1 : 2;
    assert.ok(relaxed.stdout.includes(`fixture-evidence:2,${available},0.9,false,PARTIAL`));
    assert.ok(strict.stdout.includes(`fixture-evidence:2,${available},0.9,true,FAIL`));
  }
  const unscored = run([], "unscored");
  assert.equal(unscored.status, 1);
  assert.match(unscored.stdout, /\(unscored\).*evidence none → FAIL/);
  const below = run([], "failed");
  assert.equal(below.status, 1);
  assert.match(below.stdout, /gate .*below threshold.*evidence complete → FAIL/);
  assert.match(below.stdout, /fixture-evidence:2,2,0\.9,false,FAIL/);
});

function jsonReport(result: ReturnType<typeof run>): EvalGateReport {
  assert.equal(result.stdout.trim().split("\n").length, 1, "JSON stdout must contain one report only");
  const report = JSON.parse(result.stdout) as EvalGateReport;
  assert.equal(report.kind, "arova-eval-gate-report");
  assert.equal(report.version, 1);
  assert.equal(report.exitCode, result.status);
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_FIXTURE_PROVIDER_DETAIL|fixture instructions|postgresql:\/\/|DATABASE_URL/);
  return report;
}

test("actual CLI JSON reports acknowledged history ID, policy and coverage with no mixed human stdout", () => {
  const result = run(["--json", "--require-complete", "--suite", "Fixture suite"], "complete", "0");
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  const report = jsonReport(result);
  assert.equal(report.outcome, "completed");
  assert.deepEqual(report.policy, { minimumPassRate: 0, requireComplete: true });
  assert.equal(report.selectedSuites, 1);
  assert.equal(report.recordedSuites, 1);
  assert.equal(report.allSuitesPassed, true);
  const row = report.suites[0];
  assert.equal(row.suiteId, "s");
  assert.equal(row.historyId, "fixture-history-s");
  assert.equal(row.expectedTasks, 2);
  assert.equal(row.availableTasks, 2);
  assert.equal(row.missingTasks, 0);
  assert.equal(row.unstartedTasks, 0);
  assert.equal(row.verdict, "PASS");
  assert.deepEqual(row.counts, { passed: 2, failed: 0, skipped: 0, errored: 0, modelCalls: 2 });
  assert.equal(row.skipReason, null);
  assert.ok(Number.isFinite(Date.parse(row.startedAt)) && Number.isFinite(Date.parse(row.finishedAt)));
  assert.doesNotMatch(result.stdout, /fixture-evidence:|fixture-history:|provider|prompt|credential/);
});

test("actual CLI JSON distinguishes permissive exit zero from strict complete evidence", () => {
  const partial = run(["--json"], "deleted");
  assert.equal(partial.status, 0);
  assert.equal(partial.stderr, "");
  const report = jsonReport(partial);
  assert.equal(report.allSuitesPassed, false);
  assert.equal(report.suites[0].passRate, 1);
  assert.equal(report.suites[0].verdict, "PARTIAL");
  assert.equal(report.suites[0].missingTasks, 1);
  assert.equal(report.suites[0].unstartedTasks, 0);
  const ceiling = run(["--json", "--require-complete"], "ceiling");
  assert.equal(ceiling.status, 1);
  const strict = jsonReport(ceiling);
  assert.equal(strict.suites[0].status, "STOPPED_AT_CEILING");
  assert.equal(strict.suites[0].missingTasks, 0);
  assert.equal(strict.suites[0].unstartedTasks, 1);
  assert.equal(strict.suites[0].verdict, "FAIL");
  const skipped = run(["--json"], "skipped");
  assert.equal(skipped.status, 0);
  const noEvidence = jsonReport(skipped);
  assert.equal(noEvidence.suites[0].skipReason, "unconfigured-model");
  assert.equal(noEvidence.suites[0].passRate, null);
  assert.equal(noEvidence.suites[0].verdict, "NO_EVIDENCE");
  assert.equal(noEvidence.allSuitesPassed, false);
  const empty = run(["--json", "--require-complete"], "empty");
  assert.equal(empty.status, 1);
  const none = jsonReport(empty);
  assert.equal(none.outcome, "no-suites");
  assert.equal(none.selectedSuites, 0);
  assert.equal(none.recordedSuites, 0);
  assert.equal(none.allSuitesPassed, false);
});

test("actual CLI JSON usage/configuration errors report fixed outcome and never echo input values", () => {
  const bad = run(["--json", "--PRIVATE_BAD_OPTION"]);
  assert.equal(bad.status, 2);
  assert.equal(jsonReport(bad).outcome, "invalid-options");
  assert.doesNotMatch(bad.stdout + bad.stderr, /PRIVATE_BAD_OPTION/);
  const invalid = run(["--json"], undefined, "PRIVATE_BAD_THRESHOLD");
  assert.equal(invalid.status, 2);
  assert.equal(jsonReport(invalid).outcome, "invalid-configuration");
  assert.doesNotMatch(invalid.stdout + invalid.stderr, /PRIVATE_BAD_THRESHOLD/);
  const unmatched = run(["--json", "--suite", "PRIVATE_UNMATCHED"], "complete");
  assert.equal(unmatched.status, 2);
  assert.equal(jsonReport(unmatched).outcome, "unmatched-suite");
  assert.doesNotMatch(unmatched.stdout + unmatched.stderr, /PRIVATE_UNMATCHED/);
});

test("actual CLI JSON runtime errors fail closed, preserving only acknowledged history rows", () => {
  const interrupted = run(["--json"], "runtime-error");
  assert.equal(interrupted.status, 1);
  const report = jsonReport(interrupted);
  assert.equal(report.outcome, "runtime-error");
  assert.equal(report.selectedSuites, 2);
  assert.equal(report.recordedSuites, 1);
  assert.equal(report.suites[0].historyId, "fixture-history-s");
  assert.equal(report.allSuitesPassed, false);
  assert.match(interrupted.stderr, /execution did not complete/);
  const queryError = run(["--json"], "query-error");
  assert.equal(queryError.status, 1);
  const none = jsonReport(queryError);
  assert.equal(none.selectedSuites, null);
  assert.equal(none.recordedSuites, 0);
  const noAck = run(["--json"], "no-ack");
  assert.equal(noAck.status, 1);
  const noAckReport = jsonReport(noAck);
  assert.equal(noAckReport.selectedSuites, 1);
  assert.equal(noAckReport.recordedSuites, 0);
  assert.equal(noAckReport.allSuitesPassed, false);
});

test("actual CLI distinguishes explicit no-response halt from ceiling with unchanged strict/default policy", () => {
  for (const requireComplete of [false, true]) {
    const args = ["--json", ...(requireComplete ? ["--require-complete"] : [])];
    const error = run(args, "halt-error");
    assert.equal(error.status, 1);
    assert.equal(error.stderr, "");
    const noEvidence = jsonReport(error);
    assert.equal(noEvidence.suites[0].status, "STOPPED_EARLY");
    assert.deepEqual(noEvidence.suites[0].counts, { passed: 0, failed: 0, skipped: 0, errored: 1, modelCalls: 0 });
    assert.equal(noEvidence.suites[0].unstartedTasks, 1);
    assert.equal(noEvidence.suites[0].verdict, "FAIL");
    assert.equal(noEvidence.allSuitesPassed, false);
    const partial = run(args, "halt-partial");
    assert.equal(partial.status, requireComplete ? 1 : 0);
    assert.equal(partial.stderr, "");
    const report = jsonReport(partial);
    assert.equal(report.suites[0].status, "STOPPED_EARLY");
    assert.deepEqual(report.suites[0].counts, { passed: 1, failed: 0, skipped: 0, errored: 1, modelCalls: 1 });
    assert.equal(report.suites[0].expectedTasks, 3);
    assert.equal(report.suites[0].unstartedTasks, 1);
    assert.equal(report.suites[0].verdict, requireComplete ? "FAIL" : "PARTIAL");
    assert.equal(report.allSuitesPassed, false);
  }
  const human = run(["--require-complete"], "halt-partial");
  assert.equal(human.status, 1);
  assert.match(human.stdout, /fixture-history:STOPPED_EARLY:1,0,0,1,1/);
  assert.match(human.stdout, /fixture-evidence:3,3,0\.9,true,FAIL/);
  assert.match(human.stdout, /STOPPED_EARLY.*1 unstarted.*evidence partial → FAIL/);
  assert.doesNotMatch(human.stdout, /STOPPED_AT_CEILING|→ PASS/);
});
