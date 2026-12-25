import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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
    const expected = ['first', 'second'];
    const tasks = mode === 'deleted' ? [{id:'first'}] : expected.map(id=>({id}));
    const suites = mode === 'empty' ? [] : [{id:'s',name:'Fixture suite',agentId:'a',workspaceId:'w',taskIds:expected,callCeiling:mode==='ceiling'?1:2}];
    const rows = {suite:suites, agent:[{id:'a',provider:'fixture'}], task:tasks};
    export const db = {
      select(){ return { from(table){ return { where(condition){
        if (!(table.id in rows)) throw new Error('Unexpected fixture query');
        let resultRows=rows[table.id];
        if(table.id==='suite'&&condition&&condition.a==='suiteName')resultRows=resultRows.filter(r=>r.name===condition.b);
        const result=Promise.resolve(resultRows);
        result.limit=async n=>resultRows.slice(0,n);
        return result;
      } }; } }; },
      insert(table){if(table.id!=='history')throw new Error('Unexpected fixture insert');return{values:async row=>{
        if(row.trigger!=='ci')throw new Error('Missing CI history trigger');
        console.log('fixture-history:'+row.status+':'+[row.passed,row.failed,row.skipped,row.errored,row.modelCalls].join(','));
        console.log('fixture-evidence:'+ [row.expectedTaskCount,row.availableTaskCount,row.gateThreshold,row.gateRequireComplete,row.gateVerdict].join(','));
      }};}
    };
  `,
  "@/lib/suite": suiteRunner,
  "@/lib/eval-runner": `
    export async function executeEvalTask({task}) {
      const mode=process.env.EVAL_GATE_FIXTURE_MODE;
      if(mode==='skipped')throw new Error('Skipped fixture must never call a model');
      const status=mode==='unscored'?'ERROR':mode==='partial'&&task.id==='second'?'ERROR':mode==='failed'&&task.id==='second'?'FAIL':'PASS';
      return {outcome:{status,called:true}};
    }
  `,
  "@/lib/board-core": "export async function systemPromptFor(){ return 'fixture instructions'; }",
  "@/lib/model-gateway": "export function loadProfiles(){return []} export function resolveForAgent(){return {name:'fixture',configured:process.env.EVAL_GATE_FIXTURE_MODE!=='skipped'};}",
};
const mapping = Object.fromEntries(Object.entries(fixtureModules).map(([name, value]) => [name, name === "@/lib/suite" ? value : moduleUrl(value)]));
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
