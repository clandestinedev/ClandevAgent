import { randomInt, scryptSync } from 'node:crypto';
import { body, digest, empty, equal, fail, field, handle, json, mac, now, random, uuid } from './common.js';

const sec = () => Math.floor(Date.now() / 1000);
const userView = ({password_hash, ...user}) => ({...user, memory_enabled: !!user.memory_enabled, avatar_url: null});
const hashPassword = (password, salt = random()) =>
  salt + ':' + scryptSync(password, salt, 32, {N: 16384, r: 8, p: 1}).toString('base64');

function credentials() {
  const access_token = random(), refresh_token = random();
  return {
    values: [digest(access_token), digest(refresh_token), sec() + 1800, sec() + 2592000],
    response: user => json({access_token, refresh_token, token_type: 'bearer', expires_in: 1800, user: userView(user)}),
  };
}

export async function currentUser(req, env) {
  const token = /^Bearer ([\w-]{43})$/i.exec(req.headers.get('authorization') || '')?.[1];
  if (!token) fail(401, 'unauthorized');
  const hash = digest(token);
  const user = await env.DB.prepare(
    'SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.access_hash=? AND s.access_until>?'
  ).bind(hash, sec()).first();
  if (!user) fail(401, 'session_invalid');
  return {user: userView(user), hash};
}

export async function profile(req, env, user, hash, path) {
  if (path === '/auth/me' && req.method === 'GET') return json(user);
  if (path === '/auth/logout' && req.method === 'POST') {
    await env.DB.prepare('DELETE FROM sessions WHERE access_hash=?').bind(hash).run();
    return empty();
  }
  if (path === '/users/me' && req.method === 'PATCH') {
    const data = await body(req, 4096);
    const fields = [], args = [];
    for (const key of ['locale', 'name', 'nickname', 'ai_nickname', 'memory_enabled']) {
      if (!(key in data)) continue;
      let value = data[key];
      if (key === 'locale') {
        if (!['en','id'].includes(value)) fail(422, 'validation_error');
      } else if (key === 'memory_enabled') {
        if (typeof value !== 'boolean') fail(422, 'validation_error');
        value = Number(value);
      } else if (key === 'name') value = field(value, 200);
      else value = field(value ?? '', 60, false) || null;
      fields.push(key + '=?');
      args.push(value);
    }
    if (!args.length) return json(user);
    const fresh = await env.DB.prepare('UPDATE users SET ' + fields.join(',') + ' WHERE id=? RETURNING *')
      .bind(...args, user.id).first();
    return json(userView(fresh));
  }
  fail(404, 'not_found');
}

async function sendCode(env, email, code, purpose) {
  if (!env.RESEND_API_KEY) fail(503, 'email_not_configured');
  const action = purpose === 'register' ? 'mendaftar' : 'masuk';
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: {'Content-Type':'application/json', Authorization: 'Bearer ' + env.RESEND_API_KEY},
    body: JSON.stringify({from: 'ClandevAgent <' + env.EMAIL_FROM + '>', to: [email],
      subject: 'Kode verifikasi ClandevAgent',
      text: 'Kode untuk ' + action + ' ke ClandevAgent adalah ' + code + '. Berlaku 10 menit. Jangan bagikan kode ini.'}),
  });
  if (!res.ok) fail(502, 'email_delivery_failed');
}

async function requestCode(env, email, purpose, password) {
  if (!env.RESEND_API_KEY) fail(503, 'email_not_configured');
  const code = String(randomInt(1000000)).padStart(6, '0');
  const codeHash = mac(env, 'otp', purpose, email, code);
  const row = await env.DB.prepare(
    'INSERT INTO verification(email,purpose,created,code_hash,password_hash) VALUES(?,?,?,?,?) ' +
    'ON CONFLICT(email,purpose) DO UPDATE SET created=excluded.created,code_hash=excluded.code_hash,' +
    'password_hash=excluded.password_hash,attempts=0 WHERE verification.created<=excluded.created-60 RETURNING created'
  ).bind(email, purpose, sec(), codeHash, password).first();
  if (!row) fail(429, 'code_rate_limited');
  try {
    await sendCode(env, email, code, purpose);
  } catch {
    await env.DB.prepare('DELETE FROM verification WHERE email=? AND purpose=? AND code_hash=?')
      .bind(email, purpose, codeHash).run();
    fail(502, 'email_delivery_failed');
  }
  return json({ok:true, expires_in:600, resend_after:60});
}

async function verifyCode(env, email, purpose, code) {
  if (!/^\d{6}$/.test(code)) fail(400, 'code_invalid');
  const args = [email, purpose, mac(env, 'otp', purpose, email, code), sec()-600];
  // Conditional delete and failed-attempt accounting share one D1 transaction.
  const [accepted, rejected, existing] = await env.DB.batch([
    env.DB.prepare('DELETE FROM verification WHERE email=? AND purpose=? AND code_hash=? AND created>? AND attempts<5 RETURNING *').bind(...args),
    env.DB.prepare('UPDATE verification SET attempts=attempts+1 WHERE email=? AND purpose=? AND code_hash<>? AND created>? AND attempts<5 RETURNING attempts').bind(...args),
    env.DB.prepare('SELECT created,attempts FROM verification WHERE email=? AND purpose=?').bind(email, purpose),
  ]);
  if (accepted.results.length) return accepted.results[0];
  if (existing.results[0]?.created <= args[3]) fail(400, 'code_expired');
  if (existing.results[0]?.attempts >= 5 && !rejected.results.length) fail(429, 'code_too_many_attempts');
  fail(400, 'code_invalid');
}

async function authenticate(env, path, data) {
  const db = env.DB;
  const pair = credentials();
  if (path === '/auth/refresh') {
    const record = await db.prepare(
      'UPDATE sessions SET access_hash=?, refresh_hash=?, access_until=?, refresh_until=? ' +
      'WHERE refresh_hash=? AND refresh_until>? RETURNING user_id'
    ).bind(...pair.values, digest(field(data.refresh_token,500)), sec()).first();
    if (!record) fail(401, 'session_invalid');
    return pair.response(await db.prepare('SELECT * FROM users WHERE id=?').bind(record.user_id).first());
  }
  const email = field(data.email, 320).toLowerCase();
  if (!/^[a-z0-9.!#$%&'*+/=?^_{}|~-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email) || email.includes('..')) {
    fail(400, 'invalid_email');
  }
  const getUser = () => db.prepare('SELECT * FROM users WHERE email=?').bind(email).first();
  let user = await getUser();
  if (path === '/auth/login') {
    const stored = user?.password_hash;
    if (typeof data.password !== 'string' || data.password.length > 128 || !stored ||
        !equal(hashPassword(data.password, stored.split(':')[0]), stored)) fail(401, 'invalid_credentials');
  } else {
    const purpose = path.split('/')[2];
    if (purpose === 'register' && user?.password_hash) fail(409, 'email_already_registered');
    if (path.endsWith('/request')) {
      let hash = null;
      if (purpose === 'register') {
        const pass = data.password;
        if (typeof pass !== 'string' || pass.length < 8 || pass.length > 128 || !/\p{L}/u.test(pass) || !/\d/.test(pass)) fail(400, 'weak_password');
        hash = hashPassword(pass);
      }
      return requestCode(env, email, purpose, hash);
    }
    const row = await verifyCode(env, email, purpose, field(data.code,12));
    await db.prepare(
      'INSERT INTO users(id,email,password_hash,name,created_at) VALUES(?,?,?,?,?) ' +
      'ON CONFLICT(email) DO UPDATE SET password_hash=COALESCE(users.password_hash,excluded.password_hash)'
    ).bind(uuid(), email, row.password_hash, email.split('@')[0], now()).run();
    user = await getUser();
  }
  await db.prepare('INSERT INTO sessions(access_hash,refresh_hash,access_until,refresh_until,user_id) VALUES(?,?,?,?,?)')
    .bind(...pair.values, user.id).run();
  return pair.response(user);
}

// Hash passwords in a Durable Object so login is outside the HTTP Worker's CPU budget.
export class Accounts {
  constructor(ctx, env) { this.env = env; }
  fetch(req) {
    return handle(async () => authenticate(this.env, new URL(req.url).pathname.slice(7), await body(req, 4096)));
  }
}
