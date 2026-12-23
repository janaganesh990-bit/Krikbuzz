import {describe,it,expect} from 'vitest';
import {parseDatabaseUrl} from '../server/src/db.js';

describe('database deployment configuration',()=>{
  it('rejects a Supabase HTTPS project API URL before trying to connect',()=>{
    expect(()=>parseDatabaseUrl('https://example.supabase.co')).toThrow(/must begin with postgresql/);
  });
  it('accepts a session pooler URI with URL encoded password',()=>{
    const url=parseDatabaseUrl('postgresql://postgres.example:fake%40credentials@aws-0-eu-central-1.pooler.supabase.com:5432/postgres');
    expect(url.port).toBe('5432');expect(url.hostname).toContain('pooler.supabase.com');
  });
  it('rejects unresolved database password placeholders',()=>{
    expect(()=>parseDatabaseUrl('postgresql://postgres.example:[YOUR-PASSWORD]@aws-0-eu-central-1.pooler.supabase.com:5432/postgres')).toThrow(/replace/);
  });
  it('rejects malformed password encoding safely',()=>{
    expect(()=>parseDatabaseUrl('postgresql://postgres.example:fake%XX@localhost:5432/postgres')).toThrow(/URL-encoded/);
  });
  it('rejects malformed URLs without leaking the input',()=>{
    expect(()=>parseDatabaseUrl('not-a-url')).toThrow(/DATABASE_URL is invalid/);
  });
});
