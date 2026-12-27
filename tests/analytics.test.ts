import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { Pool } from 'pg';
import { registerAnalytics } from '../server/src/analytics.js';
import { initialState } from '../server/src/scoring.js';

describe('analytics read admission',()=>{
  it('coalesces same key, rejects a fifth concurrent distinct query, and releases slots',async()=>{
    const app=express();
    let release!:()=>void;
    const fence=new Promise<void>(r=>{release=r});
    const query=vi.fn(async(_sql:string,params:[string,number|null])=>{
      await fence;
      return {rows:[{id:params[0],seq:'0',state:initialState(),requested_cycle:1,current_cycle:1,over_rows:[],wicket_rows:[]}]};
    });
    registerAnalytics(app,{query} as unknown as Pool);
    const api=request(app);
    const pending=['demo','p-a','p-b','p-c'].map(id=>api.get('/api/matches/'+id+'/analytics').then(r=>r));
    await vi.waitFor(()=>expect(query).toHaveBeenCalledTimes(4));
    const same=api.get('/api/matches/demo/analytics').then(r=>r);
    try{
      const overflow=await api.get('/api/matches/p-d/analytics');
      expect(overflow.status).toBe(503);
      expect(overflow.headers['retry-after']).toBe('1');
      expect(query).toHaveBeenCalledTimes(4);
    }finally{release();}
    expect((await Promise.all(pending)).every(r=>r.status===200)).toBe(true);
    expect((await same).status).toBe(200);
    expect(query).toHaveBeenCalledTimes(4);
    expect((await api.get('/api/matches/p-d/analytics')).status).toBe(200);
    expect(query).toHaveBeenCalledTimes(5);
  });
});
