import { currentUser, profile } from './src/accounts.js';
import { equal, fail, handle, json, mac, uuid } from './src/common.js';
export { Accounts } from './src/accounts.js';
export { Workspace } from './src/workspace.js';

async function api(request, env, documentRequestId) {
  const url = new URL(request.url);
  if (url.protocol !== 'https:') fail(400, 'https_required');
  if (url.pathname === '/health') return json({status:'ok', runtime:'workers'});
  if (!url.pathname.startsWith('/api/v1/')) fail(404,'not_found');
  const path = url.pathname.slice(7);
  if (path === '/health') {
    try {
      await env.DB.prepare('SELECT 1 FROM users LIMIT 1').first();
      const probe = await env.WORKSPACES.getByName('readiness').fetch('https://internal/health');
      if (!probe.ok || !env.WORKSPACE_KEY) fail(503,'api_unavailable');
      return json({status:'ok', runtime:'workers', database:'d1', storage:'durable_objects',
        email_configured: Boolean(env.RESEND_API_KEY), model_configured: Boolean(env.DEFAULT_AI_API_KEY || env.AI),
        workers_ai_configured: Boolean(env.AI)});
    } catch { fail(503,'api_unavailable'); }
  }
  // This pre-existing private APK is the only file still served by the original host.
  if (path === '/android/ClandevAgent.apk' && ['GET','HEAD'].includes(request.method)) {
    if (!env.API || !/^[\w-]{43}$/.test(url.searchParams.get('ticket'))) fail(404, 'file_not_found');
    url.protocol = 'http:';
    const headers = new Headers();
    for (const h of ['Range','If-Range']) if (request.headers.has(h)) headers.set(h,request.headers.get(h));
    try { return await env.API.fetch(new Request(url,{method:request.method,headers,redirect:'manual'})); }
    catch { fail(503, 'api_unavailable'); }
  }
  if (request.method === 'POST' && /^\/auth\/(login|refresh|(register|email)\/(request|verify))$/.test(path)) {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (!(await env.AUTH_LIMIT.limit({key:ip})).success) fail(429,'rate_limited');
    return env.ACCOUNTS.getByName(ip).fetch(request);
  }
  if (path === '/auth/google' || path === '/auth/dev') fail(404, 'not_found');
  const fileId = /^\/files\/([a-f0-9-]{36})\/content$/.exec(path)?.[1];
  let user;
  if (fileId && request.method === 'GET') {
    const [id, until, signature] = (url.searchParams.get('token') || '').split('.');
    if (!signature || Number(until) <= Date.now() || !equal(signature, mac(env,'file',id,fileId,until))) fail(403,'forbidden');
    user = {id};
  } else {
    const auth = await currentUser(request, env);
    user = auth.user;
    if (path.startsWith('/auth/') || path === '/users/me') return profile(request, env, user, auth.hash, path);
  }
  const internal = new Request(request);
  internal.headers.delete('Authorization');
  internal.headers.delete('X-Document-Request-Id');
  if (documentRequestId) internal.headers.set('X-Document-Request-Id',documentRequestId);
  internal.headers.set('X-Workspace-User',encodeURIComponent(JSON.stringify(user)));
  return env.WORKSPACES.getByName('user:' + user.id).fetch(internal);
}

export default {
  async fetch(request, env) {
    const url=new URL(request.url);
    const documentRoute=url.pathname.startsWith('/api/v1/drop-doc/') ||
      url.pathname==='/api/v1/files' && url.searchParams.get('kind')==='drop_source';
    const documentRequestId=documentRoute ? uuid() : null;
    const result = request.method === 'OPTIONS' ? new Response(null,{status:204}) :
      await handle(() => api(request,env,documentRequestId));
    const res = new Response(result.body,result);
    res.headers.set('Cache-Control','no-store');
    res.headers.set('X-Content-Type-Options','nosniff');
    res.headers.set('Referrer-Policy','no-referrer');
    res.headers.set('X-Frame-Options','DENY');
    res.headers.set('Access-Control-Allow-Origin','https://clandev.id');
    res.headers.set('Access-Control-Allow-Methods','GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.headers.set('Access-Control-Allow-Headers','Authorization, Content-Type, Accept, Accept-Language');
    if (documentRequestId) {
      res.headers.set('X-Request-Id',documentRequestId);
      res.headers.set('Access-Control-Expose-Headers','X-Request-Id');
      if (res.status===401 || res.status===403) console.info(JSON.stringify({
        event:'document_request',id:documentRequestId,stage:'authorize',status:res.status,
      }));
    }
    return res;
  },
  async scheduled(_event, env) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE refresh_until <= unixepoch()"),
      env.DB.prepare("DELETE FROM verification WHERE created <= unixepoch()-600"),
    ]);
  }
};
