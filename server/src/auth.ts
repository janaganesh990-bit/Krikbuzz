import { createHmac, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import type { Express, RequestHandler, Request } from 'express';
import type { Pool } from 'pg';

export type User = { id: string; email: string; name: string; role: 'fan'|'admin' };
declare global { namespace Express { interface Request { user?: User; } } }
const scrypt = (password:string,salt:string,keylen:number)=>new Promise<Buffer>((resolve,reject)=>{
  scryptCallback(password,salt,keylen,{N:32768,r:8,p:3,maxmem:64*1024*1024},(error,key)=>error?reject(error):resolve(key));
});
const developmentSecret = randomBytes(32).toString('hex');
function jwtSecret() {
  const value = process.env.JWT_SECRET;
  if (!value && process.env.NODE_ENV === 'production') throw new Error('JWT_SECRET required in production');
  if (value && value.length < 32) throw new Error('JWT_SECRET must have at least 32 characters');
  return value || developmentSecret;
}
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
export function issueToken(user: User): string {
  const head = b64({ alg:'HS256',typ:'JWT' });
  const now = Math.floor(Date.now() / 1000);
  const body = b64({sub:user.id,iat:now,exp:now+12*60*60,iss:'krikbuzz-live',aud:'krikbuzz-fan'});
  const sig = createHmac('sha256',jwtSecret()).update(head+'.'+body).digest('base64url');
  return head+'.'+body+'.'+sig;
}
export function verifyToken(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3 || token.length > 4096) return null;
  const [head,body,sig] = parts;
  try {
    const expected = createHmac('sha256',jwtSecret()).update(head+'.'+body).digest();
    const signature = Buffer.from(sig,'base64url');
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return null;
    const header = JSON.parse(Buffer.from(head,'base64url').toString());
    const claim = JSON.parse(Buffer.from(body,'base64url').toString());
    const now = Math.floor(Date.now()/1000);
    if (header.alg !== 'HS256' || claim.iss !== 'krikbuzz-live' || claim.aud !== 'krikbuzz-fan' ||
      typeof claim.sub !== 'string' || !Number.isInteger(claim.exp) || claim.exp <= now) return null;
    return claim.sub;
  } catch { return null; }
}
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = await scrypt(password,salt,64) as Buffer;
  return 'scrypt$'+salt+'$'+derived.toString('hex');
}
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const [format,salt,key] = hash.split('$');
  if (format !== 'scrypt' || !salt || !key) return false;
  const stored = Buffer.from(key,'hex');
  const derived = await scrypt(password,salt,64) as Buffer;
  return derived.length === stored.length && timingSafeEqual(derived,stored);
}
function publicUser(row: any): User { return {id:row.id,email:row.email,name:row.name,role:row.role}; }
export function requireAuth(pool: Pool): RequestHandler {
  return async (req,res,next) => {
    try {
      const token = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
      const id = token && verifyToken(token);
      if (!id) { res.status(401).json({error:'Authentication required'}); return; }
      const {rows} = await pool.query('SELECT id,email,name,role FROM users WHERE id=$1',[id]);
      if (!rows[0]) { res.status(401).json({error:'Authentication required'}); return; }
      req.user = publicUser(rows[0]);
      next();
    } catch (err) { next(err); }
  };
}
export function requireAdmin(pool: Pool): RequestHandler[] {
  return [requireAuth(pool),(req,res,next) => {
    if (req.user?.role !== 'admin') {res.status(403).json({error:'Admin role required'});return;} next();
  }];
}
function validEmail(email: unknown): email is string {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}
function validPassword(password: unknown): password is string {
  return typeof password === 'string' && password.length >= 8 && password.length <= 128;
}
export async function provisionAdmin(pool: Pool) {
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email && !password) return;
  if (!validEmail(email) || !validPassword(password)) throw new Error('Admin email and password invalid');
  const existing = await pool.query('SELECT role FROM users WHERE email=$1',[email.trim().toLowerCase()]);
  if (existing.rows[0]) {
    if (existing.rows[0].role !== 'admin') throw new Error('Configured administrator email already belongs to a fan');
    return;
  }
  await pool.query("INSERT INTO users(id,email,name,password_hash,role) VALUES($1,$2,$3,$4,'admin') ON CONFLICT(email) DO NOTHING",[
    randomUUID(),email.trim().toLowerCase(),process.env.ADMIN_NAME?.trim() || 'Krikbuzz Admin', await hashPassword(password)
  ]);
}
const attempts = new Map<string,{count:number,expires:number}>();
function authRateLimit(req: Request): boolean {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now(), previous = attempts.get(key);
  if (!previous || previous.expires <= now) attempts.set(key,{count:1,expires:now+60000});
  else { previous.count++; if (previous.count>30) return false; }
  if (attempts.size>1000) for (const [k,v] of attempts) if (v.expires<now) attempts.delete(k);
  return true;
}
export function setupAuth(app: Express, pool: Pool) {
  jwtSecret();
  app.post('/api/auth/signup',async(req,res,next)=>{
    if (!authRateLimit(req)) {res.status(429).json({error:'Please try again shortly'});return;}
    const {email,password,name} = req.body ?? {};
    if (!validEmail(email) || !validPassword(password) || typeof name !== 'string' || !name.trim() || name.trim().length>80) {
      res.status(400).json({error:'Provide a valid email, name and password (8–128 characters)'});return;
    }
    try {
      const row = await pool.query("INSERT INTO users(id,email,name,password_hash,role) VALUES($1,$2,$3,$4,'fan') RETURNING id,email,name,role",[
        randomUUID(),email.trim().toLowerCase(),name.trim(),await hashPassword(password)]);
      const user = publicUser(row.rows[0]); res.status(201).json({token:issueToken(user),user});
    } catch (err:any) {if (err.code==='23505') {res.status(409).json({error:'An account with that email already exists'});return;}next(err);}
  });
  app.post('/api/auth/login',async(req,res,next)=>{
    if (!authRateLimit(req)) {res.status(429).json({error:'Please try again shortly'});return;}
    const {email,password}=req.body??{};
    if (!validEmail(email) || !validPassword(password)) {res.status(401).json({error:'Invalid email or password'});return;}
    try {
      const {rows}=await pool.query('SELECT * FROM users WHERE email=$1',[email.trim().toLowerCase()]);
      const row=rows[0];
      if (!row) { await scrypt(password,'unknown-account-salt',64); res.status(401).json({error:'Invalid email or password'}); return; }
      if (!await verifyPassword(password,row.password_hash)) {res.status(401).json({error:'Invalid email or password'});return;}
      const user=publicUser(row); res.json({token:issueToken(user),user});
    } catch (e) { next(e); }
  });
  app.get('/api/auth/me',requireAuth(pool),(req,res)=>{res.json({user:req.user});});
}
