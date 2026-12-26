import type { Express } from 'express';
import type { Pool } from 'pg';
import { requireAdmin } from './auth.js';
import { hasGroq } from './ai.js';
import { createGroqBudget } from './groq-budget.js';

/** Administrative, sanitized diagnostic only. No credentials, text, ball payloads,
 * or raw provider errors. Never probe Groq or consume its budget to answer this. */
export function registerAiStatus(app:Express,pool:Pool){
  const budget=createGroqBudget(pool);
  app.get('/api/admin/ai/status',...requireAdmin(pool),async(_req,res,next)=>{
    res.setHeader('Cache-Control','no-store');
    try{
      const [usage,queue]=await Promise.all([
        budget.snapshot(),
        pool.query(`SELECT status,count(*)::int AS total,
          count(*) FILTER (WHERE created_at>=clock_timestamp()-interval '24 hours')::int AS recent,
          min(created_at) AS oldest, max(updated_at) AS latest_update
          FROM ai_jobs GROUP BY status`)
      ]);
      const rows=queue.rows.map(r=>({status:String(r.status),total:Number(r.total),recent:Number(r.recent),oldest:r.oldest,latestUpdate:r.latest_update}));
      res.json({configured:hasGroq(),asOf:new Date().toISOString(),budget:usage,queue:rows});
    }catch(e){next(e)}
  });
}
