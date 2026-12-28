import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './worker.js';

const base = 'https://agent-api.clandev.id';
const api = base + '/api/v1';
const ticket = 't'.repeat(43);

test('rejects insecure transport and non-API paths', async () => {
  for (const [url, status] of [['http://agent-api.clandev.id/health', 400], [base + '/docs', 404]]) {
    assert.equal((await worker.fetch(new Request(url), {})).status, status);
  }
});

test('routes authenticated SSE to the user workspace without sharing session credentials', async () => {
  let forwarded;
  const stream = new TransformStream();
  const env = {
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: 'u1', password_hash: 'private' }) }) }) },
    WORKSPACES: { getByName(key) {
      assert.equal(key, 'user:u1');
      return { fetch(req) {
        forwarded = req;
        return new Response(stream.readable, { headers: { 'Content-Type': 'text/event-stream' } });
      } };
    } },
  };
  const url = api + '/chats/1/messages?x=1';
  const res = await worker.fetch(new Request(url, {
    method: 'POST', headers: { Authorization: 'Bearer ' + ticket, 'X-Workspace-User': 'stale' }, body: '{}',
  }), env);
  assert.equal(forwarded.url, url);
  assert.equal(forwarded.headers.get('Authorization'), null);
  const user = JSON.parse(decodeURIComponent(forwarded.headers.get('X-Workspace-User')));
  assert.equal(user.id, 'u1');
  assert.equal(user.password_hash, undefined);
  assert.equal(await forwarded.text(), '{}');
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal(res.headers.get('Content-Type'), 'text/event-stream');
  assert.equal(res.body, stream.readable);
});

test('liveness is independent of the database and readiness reports an outage', async () => {
  assert.equal((await worker.fetch(new Request(base + '/health'), {})).status, 200);
  const res = await worker.fetch(new Request(api + '/health'), {});
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { code: 'api_unavailable' });
});

test('only ticketed APK downloads use the tunnel and preserve range headers', async () => {
  let forwarded;
  const env = { API: { fetch(req) {
    forwarded = req;
    return new Response('abc', { status: 206 });
  } } };
  const url = api + '/android/ClandevAgent.apk';
  assert.equal((await worker.fetch(new Request(url), env)).status, 404);
  assert.equal((await worker.fetch(new Request(api + '/code/projects'), env)).status, 401);
  assert.equal(forwarded, undefined);
  const request = new Request(url + '?ticket=' + ticket, {
    headers: { Range: 'bytes=0-2', Authorization: 'Bearer test' },
  });
  const res = await worker.fetch(request, env);
  assert.equal(res.status, 206);
  assert.equal(forwarded.headers.get('range'), 'bytes=0-2');
  assert.equal(forwarded.headers.has('authorization'), false);
  assert.equal(forwarded.url, request.url.replace('https:', 'http:'));
  env.API.fetch = () => { throw new Error('offline'); };
  assert.equal((await worker.fetch(request, env)).status, 503);
});

test('limits repeated sign-in requests before contacting the account service', async () => {
  const env = { AUTH_LIMIT: { limit: async () => ({ success: false }) } };
  const res = await worker.fetch(new Request(api + '/auth/login', {
    method: 'POST', headers: { 'CF-Connecting-IP': '192.0.2.1' },
  }), env);
  assert.equal(res.status, 429);
});
