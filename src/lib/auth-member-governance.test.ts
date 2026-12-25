import { test } from "node:test";
import assert from "node:assert/strict";
import { type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { z } from "zod";
import { events, memberships, sessions } from "../db/schema.ts";
import { governWorkspaceMembership } from "./auth-member-governance.ts";
import { hashSessionToken } from "./auth-admission.ts";
import { MEMBER_ROLES } from "./auth-membership.ts";
import { membershipLockBusy } from "./auth-membership-lock.ts";

const A = "70000000-0000-4000-8000-000000000001", B = "70000000-0000-4000-8000-000000000002";
const owner = "70000000-0000-4000-8000-000000000003", other = "70000000-0000-4000-8000-000000000004", member = "70000000-0000-4000-8000-000000000005";
const sessionA = "70000000-0000-4000-8000-000000000061", sessionB = "70000000-0000-4000-8000-000000000062", sessionMember = "70000000-0000-4000-8000-000000000063", foreignSession = "70000000-0000-4000-8000-000000000064";
const expiry = new Date("2027-01-01T00:00:00Z");
const actor = { userId: owner, workspaceId: A, role: "owner" };
const actorOther = { userId: other, workspaceId: A, role: "owner" };
const raw = "fixture-owner-session", rawOther = "fixture-other-owner";
const dialect = new PgDialect();
type Membership = { id: string; workspaceId: string; userId: string; role: string; removedAt: Date | null };
type Session = { id: string; workspaceId: string; userId: string; tokenHash: string; expiresAt: Date };
type Event = { workspaceId: string; type: string; detail: string };
function fixture(twoOwners = false) {
  const s = {
    clock: new Date("2026-12-25T00:00:00Z"),
    members: [
      { id:"m1",workspaceId:A,userId:owner,role:"owner",removedAt:null },
      { id:"m2",workspaceId:A,userId:other,role:twoOwners?"owner":"viewer",removedAt:null },
      { id:"m3",workspaceId:A,userId:member,role:"operator",removedAt:null },
      { id:"m4",workspaceId:B,userId:member,role:"viewer",removedAt:null },
    ] as Membership[],
    sessions:[
      { id:sessionA,workspaceId:A,userId:owner,tokenHash:hashSessionToken(raw),expiresAt:expiry },
      { id:sessionB,workspaceId:A,userId:other,tokenHash:hashSessionToken(rawOther),expiresAt:expiry },
      { id:sessionMember,workspaceId:A,userId:member,tokenHash:hashSessionToken("member-fixture"),expiresAt:expiry },
      { id:foreignSession,workspaceId:B,userId:member,tokenHash:hashSessionToken("foreign-fixture"),expiresAt:expiry },
    ] as Session[],
    events: [] as Event[],
    trace: [] as string[], failAudit:false, busy:false, expireAfterMembers:false,
  };
  let queue = Promise.resolve();
  // Serial transaction fixture models the shared lock and asserts generated SQL/order.
  const database = {
    transaction: async (body: (tx: unknown) => Promise<unknown>) => {
      const previous = queue;
      let release!: () => void;
      queue = new Promise<void>(resolve=>{release=resolve;});
      await previous;
      const snapshot = structuredClone({members:s.members,sessions:s.sessions,events:s.events});
      let locked=false, sessionsLocked=false, membersLocked=false, checkedExpiry=false;
      s.trace.push("begin");
      const assertLock=()=>assert.ok(locked,"global membership lock must precede reads/writes");
      const select = (fields:Record<string,unknown>) => {
        let table:unknown, predicate:SQL, rowLock=false;
        const rows=()=>{
          assertLock();
          const q=dialect.sqlToQuery(predicate);const p=q.params;
          if(table===sessions){
            assert.match(q.sql,/"sessions"\."workspace_id" = /);
            assert.match(q.sql,/"sessions"\."expires_at" > statement_timestamp\(\)/);
            if(fields.userId){
              assert.ok(rowLock); sessionsLocked=true;s.trace.push("sessions_locked");
              const [workspace,hash,actorId,targetId]=p;
              return s.sessions.filter(x=>x.workspaceId===workspace&&((x.tokenHash===hash&&x.userId===actorId&&x.expiresAt>s.clock)||(targetId&&x.userId===targetId)));
            }
            assert.ok(membersLocked);assert.match(q.sql,/"sessions"\."id" = /);checkedExpiry=true;s.trace.push("expiry_rechecked");
            const [id,workspace,hash,user]=p;
            return s.sessions.filter(x=>x.id===id&&x.workspaceId===workspace&&x.tokenHash===hash&&x.userId===user&&x.expiresAt>s.clock);
          }
          assert.equal(table,memberships);assert.ok(sessionsLocked);
          assert.match(q.sql,/"memberships"\."removed_at" is null/);
          if(fields.count){
            assert.ok(membersLocked);s.trace.push("owners_counted");assert.equal(p[1],"owner");
            return [{count:s.members.filter(x=>x.workspaceId===p[0]&&x.role==="owner"&&x.removedAt===null).length}];
          }
          assert.ok(rowLock);membersLocked=true;s.trace.push("memberships_locked");
          if(s.expireAfterMembers)s.clock=new Date("2027-02-01T00:00:00Z");
          return s.members.filter(x=>x.workspaceId===p[0]&&p.slice(1).includes(x.userId)&&x.removedAt===null);
        };
        const chain={
          from:(value:unknown)=>{table=value;return chain;},
          where:(value:SQL)=>{predicate=value;return chain;},
          orderBy:()=>chain,limit:()=>chain,
          for:(mode:string)=>{assert.equal(mode,"update");rowLock=true;return chain;},
          then:(resolve:(r:unknown[])=>void,reject:(e:unknown)=>void)=>{try{resolve(rows())}catch(error){reject(error)}},
        };
        return chain;
      };
      const tx={
        execute:async(query:SQL)=>{
          const statement=dialect.sqlToQuery(query).sql;
          if(statement==="set local lock_timeout = '5s'"){assert.equal(locked,false);s.trace.push("bounded_timeout");return;}
          assert.equal(statement,"select pg_advisory_xact_lock(1095913302, 1)");
          if(s.busy)throw {cause:{code:"55P03"}};
          s.trace.push("global_lock");locked=true;
        },
        select,
        update:(table:unknown)=>{
          assert.equal(table,memberships);
          return {set:(data:Partial<Membership>)=>({where:(predicate:SQL)=>({returning:async()=>{
            assertLock();assert.ok(membersLocked&&checkedExpiry);s.trace.push("membership_write");
            const q=dialect.sqlToQuery(predicate);const [id,workspace,user]=q.params;
            assert.match(q.sql,/"memberships"\."removed_at" is null/);
            const row=s.members.find(x=>x.id===id&&x.workspaceId===workspace&&x.userId===user&&x.removedAt===null);
            if(!row)return [];
            Object.assign(row,data);return [{id:row.id}];
          }})})};
        },
        delete:(table:unknown)=>{
          assert.equal(table,sessions);
          return {where:async(predicate:SQL)=>{
            assertLock();assert.ok(checkedExpiry);s.trace.push("sessions_revoked");
            const q=dialect.sqlToQuery(predicate);const [workspace,user]=q.params;
            assert.match(q.sql,/"sessions"\."workspace_id" = /);assert.match(q.sql,/"sessions"\."user_id" = /);
            s.sessions=s.sessions.filter(x=>!(x.workspaceId===workspace&&x.userId===user));
          }};
        },
        insert:(table:unknown)=>{
          assert.equal(table,events);
          return {values:async(value:Event)=>{assertLock();assert.ok(checkedExpiry);s.trace.push("audit_write");if(s.failAudit)throw Error("fixture late audit failure");s.events.push(value);}};
        },
      };
      try {const result=await body(tx);s.trace.push("commit");return result;}
      catch(error){Object.assign(s,snapshot);s.trace.push("rollback");throw error;}
      finally{release();}
    },
  } as unknown as Parameters<typeof governWorkspaceMembership>[0];
  return {s,database};
}
const call=(f:ReturnType<typeof fixture>,command:Parameters<typeof governWorkspaceMembership>[4],who=actor,token=raw,workspace=A)=>governWorkspaceMembership(f.database,workspace,who,token,command);

test("all four installed roles validate; legacy member remains supported",()=>{
  const schema=z.enum(MEMBER_ROLES);
  for(const role of ["owner","operator","viewer","member"])assert.equal(schema.parse(role),role);
  assert.equal(schema.safeParse("admin").success,false);
});
test("the exact current owner session and membership are rechecked under the bounded shared lock",async()=>{
  for(const which of ["stale","expired","demoted","removed","wrong-workspace","expired-after-lock"]){
    const f=fixture();let token=raw,workspace=A;
    if(which==="stale")token="wrong-fixture-token";
    if(which==="expired")f.s.clock=new Date("2027-02-01");
    if(which==="demoted")f.s.members[0].role="viewer";
    if(which==="removed")f.s.members[0].removedAt=new Date();
    if(which==="wrong-workspace")workspace=B;
    if(which==="expired-after-lock")f.s.expireAfterMembers=true;
    const before=structuredClone({members:f.s.members,sessions:f.s.sessions});
    assert.equal((await call(f,{kind:"role",userId:member,role:"viewer"},actor,token,workspace)).ok,false,which);
    assert.deepEqual({members:f.s.members,sessions:f.s.sessions},before);
    assert.equal(f.s.events.length,0);
  }
  const f=fixture();f.s.busy=true;
  const refused=await call(f,{kind:"role",userId:member,role:"viewer"});
  assert.equal(refused.ok,false);if(!refused.ok)assert.match(refused.error,/busy/);
  assert.equal(f.s.events.length,0);
  assert.ok(membershipLockBusy({cause:{code:"55P03"}}));
  assert.ok(membershipLockBusy({code:"40P01"}));
  assert.equal(membershipLockBusy({code:"23505"}),false);
});
test("last active owner cannot be demoted to any non-owner role or remove themselves",async()=>{
  const f=fixture();
  for(const role of ["viewer","operator","member"] as const){
    const result=await call(f,{kind:"role",userId:owner,role});
    assert.equal(result.ok,false);if(!result.ok)assert.match(result.error,/last owner/);
  }
  assert.equal((await call(f,{kind:"remove",userId:owner.toUpperCase()})).ok,false);
  assert.equal(f.s.members[0].role,"owner");assert.equal(f.s.members[0].removedAt,null);assert.equal(f.s.events.length,0);
});
test("operators, viewers and the historical member alias can be assigned by a live owner",async()=>{
  const f=fixture();
  for(const role of ["viewer","member","operator","owner"] as const){
    const result=await call(f,{kind:"role",userId:member,role});assert.equal(result.ok,true);
    assert.equal(f.s.members.find(x=>x.userId===member&&x.workspaceId===A)?.role,role);
  }
  assert.equal(f.s.members.find(x=>x.userId===member&&x.workspaceId===B)?.role,"viewer");
  assert.equal(f.s.sessions.length,4);assert.equal(f.s.events.length,4);
  assert.deepEqual(f.s.trace.slice(0,8),["begin","bounded_timeout","global_lock","sessions_locked","memberships_locked","expiry_rechecked","membership_write","audit_write"]);
});
test("removal revokes only the target's source workspace sessions, role and audit atomically",async()=>{
  const f=fixture();
  assert.equal((await call(f,{kind:"remove",userId:member})).ok,true);
  assert.ok(f.s.members.find(x=>x.userId===member&&x.workspaceId===A)?.removedAt);
  assert.equal(f.s.members.find(x=>x.userId===member&&x.workspaceId===B)?.removedAt,null);
  assert.ok(!f.s.sessions.some(x=>x.id===sessionMember));assert.ok(f.s.sessions.some(x=>x.id===foreignSession));
  assert.equal(f.s.events[0].workspaceId,A);assert.equal(f.s.events[0].type,"person.removed");
  assert.deepEqual(f.s.trace,["begin","bounded_timeout","global_lock","sessions_locked","memberships_locked","expiry_rechecked","membership_write","sessions_revoked","audit_write","commit"]);
  assert.equal((await call(f,{kind:"role",userId:member,role:"owner"})).ok,false);
});
test("concurrent owners cannot remove/demote each other until no owner remains",async()=>{
  for(const operation of ["remove","role"] as const){
    const f=fixture(true);
    const a=operation==="remove"?({kind:"remove",userId:other} as const):({kind:"role",userId:other,role:"viewer"} as const);
    const b=operation==="remove"?({kind:"remove",userId:owner} as const):({kind:"role",userId:owner,role:"viewer"} as const);
    const results=await Promise.all([call(f,a),call(f,b,actorOther,rawOther)]);
    assert.equal(results.filter(x=>x.ok).length,1);assert.equal(f.s.members.filter(x=>x.workspaceId===A&&x.role==="owner"&&!x.removedAt).length,1);assert.equal(f.s.events.length,1);
  }
});
test("audit failure rolls back membership and session mutations",async()=>{
  const f=fixture();f.s.failAudit=true;
  for(const command of [{kind:"remove",userId:member},{kind:"role",userId:member,role:"viewer"}] as const){
    const before=structuredClone({members:f.s.members,sessions:f.s.sessions,events:f.s.events});
    const result=await call(f,command);assert.equal(result.ok,false);
    if(!result.ok)assert.doesNotMatch(result.error,/fixture late audit failure/);
    assert.deepEqual({members:f.s.members,sessions:f.s.sessions,events:f.s.events},before);
    assert.ok(f.s.trace.includes("rollback"));
  }
});
