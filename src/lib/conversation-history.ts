import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";

export const SCAN_SIZE=64, RECORD_CHUNK=8192;
const uuid=z.string().uuid();
const search=z.object({kind:z.enum(["seat","team"]),subjectId:uuid,q:z.string().trim().min(2).max(160),beforeId:uuid.optional()}).strict();
const exact=z.object({kind:z.enum(["seat","team"]),subjectId:uuid,recordId:uuid,offset:z.coerce.number().int().min(0).max(1073741823).default(0)}).strict();
export function historyRequest(params: URLSearchParams) {
  return (params.has("recordId")?exact:search).safeParse(Object.fromEntries(params));
}
type Input=z.infer<typeof search>|z.infer<typeof exact>;
type Reader={execute(query:SQL):PromiseLike<{rows:Record<string,unknown>[]}>};
const kinds=sql`('message','provider_error','org_proposal','team_proposal','routine_proposal','approval_request','budget_stop','channel_lead','channel_memory','channel_opened','channel_post','channel_summary','channel_seat','channel_gap')`;

/** Only user-visible conversation kinds, never arbitrary metadata/attachments or a retired
 * seat. Every page revalidates its subject, cursor and row against the current workspace. */
export async function readConversation(reader: Reader,workspaceId:string,input: Input) {
  const subject=input.kind==="seat"?sql`m.agent_id=${input.subjectId} and m.team_id is null`:sql`m.team_id=${input.subjectId} and m.agent_id is null`;
  const owner=input.kind==="seat"?sql`exists(select 1 from agents s where s.id=${input.subjectId} and s.workspace_id=${workspaceId} and s.deleted_at is null)`:sql`exists(select 1 from teams t where t.id=${input.subjectId} and t.workspace_id=${workspaceId})`;
  const scope=sql`m.workspace_id=${workspaceId} and ${subject} and ${owner}
    and m.role in ('user','assistant') and m.kind in ${kinds}`;
  const author=sql`case when m.role='user' then 'User' else coalesce(
    nullif(left(m.metadata->>'authoredByName',80),''),
    (select left(s.name,80) from agents s where s.id=m.agent_id and s.workspace_id=m.workspace_id),
    'Assistant') end`;
  // Some providers embedded folded reasoning in historical assistant content. Do not
  // turn those notes into snippets or reveal them through the exact-record endpoint.
  // With malformed/nested tags, prefer omitting text to exposing an internal note.
  const visible=sql`case
    when m.role <> 'assistant' or m.content !~* '<[[:space:]]*/?[[:space:]]*think' then m.content
    when regexp_replace(m.content,'</?think>','','gi') ~* '<[[:space:]]*/?[[:space:]]*think' then ''
    when m.content ~* '<think>.*</think>'
      and m.content !~* '(<think>.*<think>|</think>.*</think>|</think>.*<think>)'
      then regexp_replace(m.content,'<think>.*</think>','','is')
    else '' end`;
  if("recordId" in input){
    const {rows}=await reader.execute(sql`select m.id,m.created_at as "createdAt",${author} as author,
        substring(${visible} from ${input.offset+1}::int for ${RECORD_CHUNK}::int) as text,
        char_length(${visible})>${input.offset+RECORD_CHUNK} as more from messages m
      where ${scope} and m.id=${input.recordId} limit 1`);
    const r=rows[0];return {record:r?{id:r.id,createdAt:r.createdAt,author:r.author,text:r.text,nextOffset:r.more?input.offset+RECORD_CHUNK:null}:null};
  }
  // The server scans a fixed page, not all earlier messages in one request. Ask PostgreSQL
  // for the actual anchor tuple rather than reconstructing its timestamp in JavaScript.
  const before=input.beforeId?sql`and (m.created_at,m.id)<(select m.created_at,m.id from messages m where ${scope} and m.id=${input.beforeId})`:sql``;
  const {rows}=await reader.execute(sql`with candidates as materialized (
      select m.id,m.created_at,${author} as author,${visible} as content from messages m
      where ${scope} ${before} order by m.created_at desc,m.id desc limit ${SCAN_SIZE+1}
    ), hits as (select *,strpos(lower(content),lower(${input.q}::text)) as pos from candidates)
    select id,created_at as "createdAt",author,case when pos>0 then
      substring(content from greatest(pos-55,1) for ${Math.max(190, input.q.length+90)}) end as snippet
    from hits order by created_at desc,id desc`);
  const page=rows.slice(0,SCAN_SIZE);
  return {matches:page.filter(row=>typeof row.snippet==="string"),scanned:page.length,next:rows.length>SCAN_SIZE?page.at(-1)?.id??null:null};
}
