import { afterEach, describe, expect, it, vi } from 'vitest'
import { cooldownFromHeaders, groqBudgetLimits, parseResetDuration, GroqBudgetError } from '../server/src/groq-budget.js'
import { classifyQuestion, generateCommentaryBatch, moderate } from '../server/src/ai.js'

afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()})
describe('Groq budget configuration and header parsing',()=>{
  it('paces the conservative shared request limits, with interactive reserves',()=>{
    for(const key of ['GROQ_REQUESTS_PER_MINUTE','GROQ_REQUESTS_PER_DAY','GROQ_COMMENTARY_REQUESTS_PER_MINUTE','GROQ_COMMENTARY_REQUESTS_PER_DAY','GROQ_COMMENTARY_MIN_INTERVAL_MS'])vi.stubEnv(key,undefined)
    expect(groqBudgetLimits()).toEqual({perMinute:6,perDay:80,commentaryPerMinute:4,commentaryPerDay:40,commentaryMinIntervalMs:2_160_000})
    vi.stubEnv('GROQ_REQUESTS_PER_MINUTE','500')
    vi.stubEnv('GROQ_REQUESTS_PER_DAY','10')
    vi.stubEnv('GROQ_COMMENTARY_REQUESTS_PER_DAY','9999')
    expect(groqBudgetLimits()).toMatchObject({perMinute:6,perDay:10,commentaryPerDay:9,commentaryMinIntervalMs:9_600_000})
    vi.stubEnv('GROQ_COMMENTARY_MIN_INTERVAL_MS','0')
    expect(groqBudgetLimits().commentaryMinIntervalMs).toBe(0)
    vi.stubEnv('GROQ_REQUESTS_PER_MINUTE','NaN')
    expect(groqBudgetLimits().perMinute).toBe(0)
  })
  it('paces active single-instance production audiences without raising any daily caps',()=>{
    vi.stubEnv('NODE_ENV','production');vi.stubEnv('EVENT_BUS',undefined)
    for(const key of ['GROQ_REQUESTS_PER_MINUTE','GROQ_REQUESTS_PER_DAY','GROQ_COMMENTARY_REQUESTS_PER_MINUTE','GROQ_COMMENTARY_REQUESTS_PER_DAY','GROQ_COMMENTARY_MIN_INTERVAL_MS'])vi.stubEnv(key,undefined)
    expect(groqBudgetLimits()).toEqual({perMinute:6,perDay:80,commentaryPerMinute:4,commentaryPerDay:40,commentaryMinIntervalMs:30_000})
    vi.stubEnv('EVENT_BUS','redis')
    expect(groqBudgetLimits().commentaryMinIntervalMs).toBe(2_160_000)
  })
  it('validates durations and supports precise reset hints',()=>{
    expect(parseResetDuration('1h2m3.5s')).toBe(3_723_500)
    expect(parseResetDuration('250ms')).toBe(250)
    expect(parseResetDuration('2m1m')).toBeNull()
    expect(parseResetDuration('1s6m')).toBeNull()
    expect(parseResetDuration('1e9s')).toBeNull()
    expect(parseResetDuration('NaN')).toBeNull()
  })
  it('chooses the longer applicable validated reset and honours Retry-After dates',()=>{
    const now=Date.parse('Wed, 23 Dec 2026 12:00:00 GMT')
    expect(cooldownFromHeaders(new Headers({'Retry-After':'120','x-ratelimit-reset-tokens':'3m'}),now)).toBe(180_000)
    expect(cooldownFromHeaders(new Headers({'Retry-After':'120','x-ratelimit-remaining-tokens':'1','x-ratelimit-reset-tokens':'3m'}),now)).toBe(120_000)
    expect(cooldownFromHeaders(new Headers({'Retry-After':'Wed, 23 Dec 2026 12:04:00 GMT'}),now)).toBe(240_000)
    expect(cooldownFromHeaders(new Headers({'Retry-After':'-20','x-ratelimit-reset-requests':'not a duration'}),now)).toBe(300_000)
    expect(cooldownFromHeaders(new Headers({'Retry-After':'1'}),now)).toBe(30_000)
    expect(cooldownFromHeaders(new Headers({'Retry-After':'999999999999'}),now)).toBe(604_800_000)
  })
})
describe('provider wrapper safety',()=>{
  it('rejects unmetered production commentary and moderation',async()=>{
    vi.stubEnv('NODE_ENV','production')
    vi.stubEnv('GROQ_API_KEY','not-a-real-test-key')
    const request=vi.fn();vi.stubGlobal('fetch',request)
    await expect(generateCommentaryBatch([])).rejects.toMatchObject({reason:'disabled',attempted:false})
    await expect(moderate('Great game')).rejects.toMatchObject({reason:'disabled',attempted:false})
    expect(request).not.toHaveBeenCalled()
  })
  it('denies provider call before network and persists actual 429 via gate',async()=>{
    vi.stubEnv('GROQ_API_KEY','not-a-real-test-key')
    const request=vi.fn().mockResolvedValue(new Response('{}',{status:429,headers:{'Retry-After':'120'}}))
    vi.stubGlobal('fetch',request)
    const budget:any={reserve:vi.fn().mockRejectedValueOnce(new GroqBudgetError('cooldown',90_000)).mockResolvedValue(undefined),record429:vi.fn().mockResolvedValue(120_000)}
    await expect(moderate('Great match',budget)).rejects.toMatchObject({reason:'cooldown',attempted:false})
    expect(request).not.toHaveBeenCalled()
    await expect(moderate('Great match',budget)).rejects.toMatchObject({reason:'rate-limited',retryAfterMs:120_000,attempted:true})
    expect(budget.record429).toHaveBeenCalledOnce()
    expect(budget.reserve).toHaveBeenCalledWith('interactive')
    expect(request).toHaveBeenCalledOnce()
  })
  it('refuses explicit unsupported Ask and still uses grounded fallback on gate denial',async()=>{
    vi.stubEnv('GROQ_API_KEY','not-a-real-test-key')
    const request=vi.fn();vi.stubGlobal('fetch',request)
    const budget:any={reserve:vi.fn().mockRejectedValue(new GroqBudgetError('day-limit',86_400_000))}
    expect(await classifyQuestion('Predict tomorrow',budget)).toEqual({intent:'unsupported',source:'deterministic'})
    expect(budget.reserve).not.toHaveBeenCalled()
    expect(await classifyQuestion('Who is the top scorer?',budget)).toEqual({intent:'top_scorer',source:'deterministic'})
    expect(budget.reserve).not.toHaveBeenCalled()
    expect(await classifyQuestion('Who leads the batting?',budget)).toEqual({intent:'unsupported',source:'deterministic'})
    expect(budget.reserve).toHaveBeenCalledWith('interactive')
    expect(request).not.toHaveBeenCalled()
  })
})
