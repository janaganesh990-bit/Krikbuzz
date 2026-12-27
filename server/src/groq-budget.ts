import type { Pool } from 'pg'
import { readFile } from 'node:fs/promises'
import { tx } from './db.js'
import { recordCount } from './performance.js'

const MINUTE=60_000, DAY=86_400_000
const MIN_COOLDOWN=30_000, DEFAULT_COOLDOWN=5*MINUTE, MAX_COOLDOWN=7*DAY
export type GroqKind='commentary'|'interactive'
export type GroqBudgetReason='cooldown'|'minute-limit'|'day-limit'|'commentary-reserve'|'commentary-pace'|'storage-unavailable'|'disabled'|'rate-limited'
export type Availability={allowed:boolean,retryAfterMs:number,reason?:GroqBudgetReason}
export class GroqBudgetError extends Error{
  constructor(readonly reason:GroqBudgetReason,readonly retryAfterMs:number,readonly attempted=false){
    super('Groq unavailable: '+reason);this.name='GroqBudgetError'
  }
}
export type GroqBudgetLimits={perMinute:number,perDay:number,commentaryPerMinute:number,commentaryPerDay:number,commentaryMinIntervalMs:number}
export type GroqBudgetSnapshot={
  limits:GroqBudgetLimits,
  usage:{lastMinute:number,lastDay:number,commentaryLastMinute:number,commentaryLastDay:number},
  blockedUntil:string|null,
  available:{commentary:Availability,interactive:Availability}
}
type Admission={at:number,kind:GroqKind}
type State={now:number,requests:Admission[],blockedUntil:number}
const allow:Availability={allowed:true,retryAfterMs:0}
const deny=(reason:GroqBudgetReason,retryAfterMs:number):Availability=>({allowed:false,reason,retryAfterMs:Math.ceil(Math.max(1,retryAfterMs))})

/** Safe upper caps intentionally lower than nominal audited free model limits.
 * The operator can reduce these values (including zero), not increase them.
 * Account limits may be lower, and tokens/other clients are not counted here.
 */
function lower(name:string,cap:number):number{
  const raw=process.env[name]
  if(raw===undefined)return cap
  if(!/^\d+$/.test(raw))return 0
  const parsed=Number(raw)
  return Number.isSafeInteger(parsed)?Math.min(cap,parsed):0
}
// Single-instance production spends commentary quota when fans are watching.
// Distributed gateways retain conservative pacing without cross-instance presence.
export function audienceCommentaryEnabled():boolean {
  return process.env.EVENT_BUS!=='redis' && process.env.NODE_ENV==='production';
}
export function groqBudgetLimits():GroqBudgetLimits{
  const perMinute=lower('GROQ_REQUESTS_PER_MINUTE',6),perDay=lower('GROQ_REQUESTS_PER_DAY',80)
  const commentaryPerDay=lower('GROQ_COMMENTARY_REQUESTS_PER_DAY',Math.min(40,Math.max(0,perDay-1)))
  // Pace commentary over a full day by default so continuous simulation does
  // not burn the allocation in minutes. Lower pacing is explicitly configurable
  // (including zero for isolated tests) but rolling request caps still apply.
  const pacing=process.env.GROQ_COMMENTARY_MIN_INTERVAL_MS
  const defaultPace=commentaryPerDay?(audienceCommentaryEnabled()?30_000:Math.ceil(DAY/commentaryPerDay)):DAY
  const parsed=pacing!==undefined&&/^\d+$/.test(pacing)?Number(pacing):NaN
  return {
    perMinute,perDay,
    commentaryPerMinute:lower('GROQ_COMMENTARY_REQUESTS_PER_MINUTE',Math.min(4,Math.max(0,perMinute-1))),
    commentaryPerDay,
    commentaryMinIntervalMs:Number.isSafeInteger(parsed)?Math.min(DAY,parsed):defaultPace
  }
}

/** Parse Groq duration headers such as 2m3.5s, 250ms, 1h2m. Never evaluate
 * arbitrary header text; each unit may occur once in descending order.
 */
export function parseResetDuration(raw:string|null):number|null{
  if(!raw||raw.length>80)return null
  let remaining=raw.trim(),total=0,last=Number.POSITIVE_INFINITY
  if(!remaining)return null
  const scale:Record<string,number>={d:DAY,h:60*MINUTE,m:MINUTE,s:1000,ms:1}
  while(remaining){
    const match=/^(\d+(?:\.\d+)?)(ms|d|h|m|s)/.exec(remaining)
    if(!match)return null
    const n=Number(match[1]),factor=scale[match[2]]
    if(!Number.isFinite(n)||factor>=last)return null
    total+=n*factor;last=factor
    remaining=remaining.slice(match[0].length)
  }
  return Number.isFinite(total)?Math.ceil(total):null
}
function retryAfter(raw:string|null,now:number):number|null{
  if(!raw||raw.length>120)return null
  const v=raw.trim()
  if(/^\d+(?:\.\d+)?$/.test(v)){
    const ms=Number(v)*1000
    return Number.isFinite(ms)?Math.ceil(ms):null
  }
  // IMF-fixdate only. Reject relaxed Date.parse strings (numbers, local dates).
  if(!/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(v))return null
  const parsed=Date.parse(v)
  return Number.isFinite(parsed)?Math.max(0,parsed-now):null
}
export function cooldownFromHeaders(headers:Headers,now=Date.now()):number{
  const candidates=[retryAfter(headers.get('retry-after'),now)]
  for(const scope of ['requests','tokens']){
    const remaining=headers.get('x-ratelimit-remaining-'+scope)?.trim()
    // Missing or zero count may indicate this limit triggered the 429;
    // if explicitly positive, the other limit's reset is more relevant.
    if(remaining===undefined||/^0(?:\.0+)?$/.test(remaining))
      candidates.push(parseResetDuration(headers.get('x-ratelimit-reset-'+scope)))
  }
  const valid=candidates.filter((v):v is number=>v!==null&&v>=0)
  return Math.ceil(Math.min(MAX_COOLDOWN,Math.max(MIN_COOLDOWN,...(valid.length?valid:[DEFAULT_COOLDOWN]))))
}
function decode(row:any,nowValue?:unknown):State{
  const now=Number(nowValue??row?.now_ms),blockedUntil=Number(row?.blocked_until_ms)
  if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(blockedUntil)||blockedUntil<0||!Array.isArray(row?.requests)||row.requests.length>1000)
    throw new Error('Invalid Groq budget state')
  const entries=row.requests.map((entry:any)=>{
    if(!Number.isSafeInteger(entry?.at)||entry.at<0||(entry.kind!=='commentary'&&entry.kind!=='interactive'))
      throw new Error('Invalid Groq admission')
    return {at:entry.at,kind:entry.kind} as Admission
  })
  return {now,blockedUntil,requests:entries.filter((r:Admission)=>r.at>now-DAY)}
}
function recent(state:State,windowMs:number,kind?:GroqKind):Admission[]{
  return state.requests.filter(r=>r.at>state.now-windowMs&&(!kind||kind===r.kind))
}
function limitDelay(entries:Admission[],limit:number,now:number,windowMs:number):number{
  if(entries.length<limit)return 0
  if(limit===0)return windowMs
  const ordered=entries.map(e=>e.at).sort((a,b)=>a-b)
  return Math.max(1,ordered[ordered.length-limit]+windowMs-now)
}
function decision(state:State,limits:GroqBudgetLimits,kind:GroqKind):Availability{
  if(limits.perDay===0||limits.perMinute===0||(kind==='commentary'&&(limits.commentaryPerDay===0||limits.commentaryPerMinute===0)))
    return deny('disabled',DAY)
  const blockers:Availability[]=[]
  const add=(reason:GroqBudgetReason,wait:number)=>{if(wait>0)blockers.push(deny(reason,wait))}
  add('cooldown',state.blockedUntil-state.now)
  add('minute-limit',limitDelay(recent(state,MINUTE),limits.perMinute,state.now,MINUTE))
  add('day-limit',limitDelay(state.requests,limits.perDay,state.now,DAY))
  if(kind==='commentary'){
    add('commentary-reserve',limitDelay(recent(state,MINUTE,'commentary'),limits.commentaryPerMinute,state.now,MINUTE))
    const commentary=recent(state,DAY,'commentary')
    add('commentary-reserve',limitDelay(commentary,limits.commentaryPerDay,state.now,DAY))
    if(commentary.length&&limits.commentaryMinIntervalMs>0)
      add('commentary-pace',Math.max(...commentary.map(r=>r.at))+limits.commentaryMinIntervalMs-state.now)
  }
  return blockers.sort((a,b)=>b.retryAfterMs-a.retryAfterMs)[0]??allow
}
const queryState=`SELECT requests,blocked_until_ms,
  floor(extract(epoch from clock_timestamp())*1000)::bigint AS now_ms FROM groq_budget_state WHERE id='global'`
export async function migrateGroqBudget(pool:Pool){
  await pool.query(await readFile(new URL('./groq-budget.sql',import.meta.url),'utf8'))
}
export type GroqBudget=ReturnType<typeof createGroqBudget>
export function createGroqBudget(pool:Pool){
  // Supplemental local fence protects against a transient DB write failure
  // recording a 429; the durable DB row is authoritative between processes.
  let localBlockedUntil=0
  const localFence=(state:State):State=>{
    const wait=Math.max(0,localBlockedUntil-Date.now())
    return {...state,blockedUntil:Math.max(state.blockedUntil,state.now+wait)}
  }
  async function read():Promise<State>{
    const r=await pool.query(queryState);return localFence(decode(r.rows[0]))
  }
  async function availability(kind:GroqKind):Promise<Availability>{
    try{return decision(await read(),groqBudgetLimits(),kind)}
    catch{return deny('storage-unavailable',MINUTE)}
  }
  async function reserve(kind:GroqKind):Promise<void>{
    let result:Availability
    try{
      result=await tx(pool,async client=>{
        const locked=await client.query(queryState+' FOR UPDATE')
        // Sample authoritative DB clock *after* the row lock to avoid stale
        // times when simultaneous gateways await the same ledger.
        const clock=await client.query('SELECT floor(extract(epoch from clock_timestamp())*1000)::bigint AS now_ms')
        const state=localFence(decode(locked.rows[0],clock.rows[0]?.now_ms))
        const result=decision(state,groqBudgetLimits(),kind)
        if(result.allowed){
          state.requests.push({at:state.now,kind})
          await client.query("UPDATE groq_budget_state SET requests=$1::jsonb WHERE id='global'",[JSON.stringify(state.requests)])
        }
        return result
      },{label:'groq.budget'})
    }catch{
      recordCount('groq.budget.storage_unavailable')
      throw new GroqBudgetError('storage-unavailable',MINUTE)
    }
    if(!result.allowed){
      recordCount('groq.budget.denied.'+result.reason)
      throw new GroqBudgetError(result.reason!,result.retryAfterMs)
    }
    recordCount('groq.budget.admitted.'+kind)
  }
  async function record429(headers:Headers):Promise<number>{
    const delay=cooldownFromHeaders(headers)
    localBlockedUntil=Math.max(localBlockedUntil,Date.now()+delay)
    recordCount('groq.rate_limited')
    try{
      const r=await pool.query(`UPDATE groq_budget_state
        SET blocked_until_ms=GREATEST(blocked_until_ms,
          floor(extract(epoch from clock_timestamp())*1000)::bigint+$1::bigint)
        WHERE id='global' RETURNING blocked_until_ms,
          floor(extract(epoch from clock_timestamp())*1000)::bigint AS now_ms`,[delay])
      if(!r.rowCount)throw new Error('Missing budget row')
      return Math.max(delay,Number(r.rows[0].blocked_until_ms)-Number(r.rows[0].now_ms))
    }catch{
      // Do not leak token headers/body or resume provider calls immediately.
      recordCount('groq.budget.cooldown_write_failed')
      return delay
    }
  }
  async function snapshot():Promise<GroqBudgetSnapshot>{
    const state=await read(),limits=groqBudgetLimits()
    return {limits,usage:{
      lastMinute:recent(state,MINUTE).length,lastDay:state.requests.length,
      commentaryLastMinute:recent(state,MINUTE,'commentary').length,commentaryLastDay:recent(state,DAY,'commentary').length
    },blockedUntil:state.blockedUntil>state.now?new Date(state.blockedUntil).toISOString():null,
    available:{commentary:decision(state,limits,'commentary'),interactive:decision(state,limits,'interactive')}}
  }
  return {availability,reserve,record429,snapshot}
}
