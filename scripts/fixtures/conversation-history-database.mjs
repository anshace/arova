import assert from 'node:assert/strict';import fs from 'node:fs';import {registerHooks} from 'node:module';
// An optional locally installed PGlite runs the actual PostgreSQL engine in memory.
const { PGlite } = await import(process.argv[2] || "@electric-sql/pglite");
import {drizzle} from 'drizzle-orm/pglite';const pg=new PGlite();const db=drizzle(pg),uid=i=>'61000000-0000-4000-8000-'+String(i).padStart(12,'0'),A=uid(1),B=uid(2),one=uid(3),two=uid(4),dead=uid(5),foreign=uid(6);const f={mode:'viewer',ws:A,db};globalThis.__history=f;
for(const file of fs.readdirSync(new URL('../../drizzle',import.meta.url)).filter(x=>x.endsWith('.sql')).sort())await pg.exec(fs.readFileSync(new URL('../../drizzle/'+file,import.meta.url),'utf8'));
await pg.query("insert into workspaces(id,name)values($1,'alpha'),($2,'beta')",[A,B]);
await pg.query("insert into teams(id,workspace_id,name)values($1,$1,'Team A'),($2,$2,'Team B')",[A,B]);
for(const [id,w] of [[one,A],[two,A],[dead,A],[foreign,B]])await pg.query("insert into agents(id,workspace_id,name,role,instructions)values($1,$2,'Test','writer','write')",[id,w]);
await pg.query('update agents set deleted_at=now() where id=$1',[dead]);
const term="NEEDLE_%", old=uid(10); const add=async(id,w,seat,team,role,kind,text,created='2025-12-31T00:00:00.100000Z')=>pg.query("insert into messages(id,workspace_id,agent_id,team_id,role,kind,content,created_at)values($1,$2,$3,$4,$5,$6,$7,$8)",[id,w,seat,team,role,kind,text,created]);
await add(old,A,one,null,'assistant','message',"begin "+'a'.repeat(9000)+term+' end');await add(uid(11),A,two,null,'user','message',term);await add(uid(12),A,dead,null,'assistant','message',term);await add(uid(13),B,foreign,null,'assistant','message',term);
await add(uid(14),A,one,null,'system','message',term);await add(uid(15),A,one,null,'assistant','memory_proposal',term);await add(uid(16),A,null,A,'assistant','channel_post',term);await add(uid(17),A,one,null,'assistant','message','NEEDLEaa');
await add(uid(18),A,one,null,'assistant','message','<think>private internal note</think> Visible final answer');
await add(uid(19),A,one,null,'assistant','message','<think>unfinished private internal note');
const ambiguous = [
  '<think><think>concealed one</think>concealed tail',
  '</think>concealed between closing-only tags</think>',
  '<think>one</think><think>two</think>after multiple blocks',
  'before <think>unclosed last',
  '</THINK>orphan tail',
  '<think >malformed note</think>tail',
];
for (const [i,text] of ambiguous.entries()) await add(uid(20+i),A,one,null,'assistant','message',text);
for(let i=0;i<205;i++)await add(uid(100+i),A,one,null,'user','message','recent filler','2026-01-01T01:01:01.12345'+i%3+'Z');
const stub=x=>'data:text/javascript;base64,'+Buffer.from(x).toString('base64');
registerHooks({resolve(spec,c,n){if(spec==='@/db')return{url:stub('export const db=globalThis.__history.db'),shortCircuit:true};if(spec==='@/lib/workspace-access')return{url:stub('export const authorizeWorkspace=async mode=>{const f=globalThis.__history;return mode==="read"&&f.mode==="viewer"?{ok:true,workspaceId:f.ws}:{ok:false,status:401,error:"unavailable"}}'),shortCircuit:true};if(spec.startsWith('@/'))return{url:new URL('../../src/'+spec.slice(2)+'.ts',import.meta.url).href,shortCircuit:true};return n(spec,c)}});
const {POST}=await import('../../src/app/api/history/search/route.ts');
async function read(fields,ws=A){const r=await POST(new Request('http://fixture/api/history/search',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded','x-arova-workspace':ws},body:new URLSearchParams({kind:'seat',subjectId:one,...fields})}));return {...await r.json(),code:r.status};}
let beforeId,seen=0,found=[];do {const r=await read({q:term.toLowerCase(),...(beforeId?{beforeId}:{})});assert.equal(r.code,200,JSON.stringify(r));seen+=r.scanned;found.push(...r.matches);beforeId=r.next;}while(beforeId);
assert.equal(seen,209+ambiguous.length);assert.deepEqual(found.map(x=>x.id),[old]);assert.ok(found[0].snippet.includes(term));assert.ok(found[0].snippet.length<250);
for(const recordId of [uid(11),uid(12),uid(13),uid(14),uid(15),uid(16)])assert.equal((await read({recordId})).record,null);
assert.equal((await read({subjectId:dead,q:term})).scanned,0);assert.equal((await read({q:term,beforeId:uid(13)})).scanned,0);assert.deepEqual((await read({kind:'team',subjectId:A,q:term})).matches.map(x=>x.id),[uid(16)]);
assert.equal((await read({recordId:uid(18)})).record.text.trim(),'Visible final answer');assert.equal((await read({recordId:uid(19)})).record.text,'');
for(const i of ambiguous.keys())assert.equal((await read({recordId:uid(20+i)})).record.text,'');
let nextPrivate,privateHits=[];do{const r=await read({q:'concealed',...(nextPrivate?{beforeId:nextPrivate}:{})});assert.equal(r.code,200);privateHits.push(...r.matches);nextPrivate=r.next;}while(nextPrivate);
assert.deepEqual(privateHits,[]);
assert.equal(found[0].author,'Test');
const first=(await read({recordId:old})).record;assert.equal(first.text.length,8192);assert.equal(first.nextOffset,8192);assert.ok((await read({recordId:old,offset:'8192'})).record.text.includes(term));
assert.equal((await read({q:term},B)).code,409);f.mode='revoked';assert.equal((await read({q:term})).code,401);await pg.close();console.log('PASS migrated PostgreSQL actual route: literal case-insensitive text, beyond board, exact chunked record, subject/role/tenant boundaries and precise cursor');
