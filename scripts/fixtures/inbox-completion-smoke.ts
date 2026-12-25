/** Exercise the real inbox entry point in a disposable, isolated PostgreSQL clone. */
import assert from "node:assert/strict";
const rid = process.env.GITHUB_RUN_ID ?? "", attempt = process.env.GITHUB_RUN_ATTEMPT ?? "";
if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    process.env.RUNNER_OS !== "Linux" || !/^\d+$/.test(rid) || !/^\d+$/.test(attempt) ||
    process.env.AROVA_SMOKE_PROJECT !== "arova-smoke-" + rid + "-" + attempt + "-restore" ||
    process.env.SCHEDULER_WORKER !== "off" ||
    process.env.DATABASE_URL !== "postgresql://arova:arova_smoke_fixture@db:5432/arova_inbox_completion_fixture") {
  throw new Error("Only run this check in the disposable hosted inbox completion fixture.");
}
const { db, pool } = await import("../../src/db/index.ts");
const { runBoundInboxJob } = await import("../../src/lib/inbox-worker-binding.ts");
const id = (n: number) => "f1000000-0000-4000-8000-" + String(n).padStart(12, "0");
const ws=id(1), seat=id(2);
try {
  assert.equal((await pool.query("SELECT current_database()='arova_inbox_completion_fixture' AND (SELECT count(*) FROM jobs)=0 AND (SELECT count(*) FROM credentials)=0 AS safe")).rows[0]?.safe,true);
  await pool.query("INSERT INTO workspaces(id,name,timezone) VALUES ($1,'Synthetic inbox completion fixture','UTC')",[ws]);
  await pool.query("INSERT INTO agents(id,workspace_id,name,role,provider) VALUES ($1,$2,'Controlled seat','fixture','local')",[seat,ws]);
  for (const [i,mode] of ["success","insert-refusal","terminal-refusal","cancel","lost-ack"].entries()) {
    const messageId=id(10+i), jobId=id(20+i);
    const claim={jobId,workspaceId:ws,workerId:"inbox-fixture",attempt:1};
    const refs={agentId:seat,messageId};
    await pool.query("INSERT INTO messages(id,workspace_id,agent_id,role,content) VALUES ($1,$2,$3,'user',$4)",[messageId,ws,seat,mode]);
    await pool.query("INSERT INTO jobs(id,workspace_id,kind,subject_id,payload,status,attempts,worker_id) VALUES ($1,$2,'inbox_message',$3,$4,'RUNNING',1,$5)",[jobId,ws,seat,refs,claim.workerId]);
    if (mode==="insert-refusal") await pool.query("ALTER TABLE messages ADD CONSTRAINT inbox_fixture_refuse_reply CHECK (content <> 'synthetic insert-refusal')");
    if (mode==="terminal-refusal") await pool.query(`ALTER TABLE jobs ADD CONSTRAINT inbox_fixture_refuse_terminal CHECK (id <> '${jobId}' OR status <> 'SUCCEEDED')`);
    let dispatches=0;
    const syntheticReply=async()=>{
      dispatches++;
      if(mode==="cancel") await pool.query("UPDATE jobs SET status='CANCELLED' WHERE id=$1",[jobId]);
      return {content:"synthetic "+mode,kind:"message" as const,metadata:{}};
    };
    // Simulate a transport losing the acknowledgment *after* an actual PostgreSQL COMMIT.
    const database = mode!=="lost-ack" ? db : Object.assign(Object.create(db), {
      transaction: async (fn: Parameters<typeof db.transaction>[0]) => {
        await db.transaction(fn);
        throw new Error("Synthetic lost commit acknowledgement");
      },
    }) as typeof db;
    assert.equal(await runBoundInboxJob(database,claim,seat,refs,syntheticReply),mode==="success"?"completed":"uncertain");
    const [record]=(await pool.query("SELECT status,last_error,(SELECT count(*)::int FROM messages WHERE workspace_id=$2 AND agent_id=$3 AND role='assistant' AND metadata->>'replyToInboxMessageId'=$4) AS replies FROM jobs WHERE id=$1",[jobId,ws,seat,messageId])).rows;
    const committed=mode==="success"||mode==="lost-ack";
    assert.equal(record.status,committed?"SUCCEEDED":mode==="cancel"?"CANCELLED":"FAILED",mode);
    assert.equal(record.replies,committed?1:0,mode);
    if(mode.endsWith("refusal")) assert.match(record.last_error,/may have been attempted/);
    assert.equal(await runBoundInboxJob(db,claim,seat,refs,syntheticReply),"not-owned");assert.equal(dispatches,1);
  }
  assert.equal((await pool.query("SELECT (SELECT count(*) FROM model_usage)=0 AND (SELECT count(*) FROM external_effects)=0 AS safe")).rows[0]?.safe,true);
  console.log("PASS inbox reply and successful job commit together; late refusal, cancelled claim and lost acknowledgement never produce an orphan or replay");
} finally {
  await pool.end();
}
