import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate/browser';
import { Miniflare, convertV4MiniflareOptions, FormData, Response } from 'miniflare';
import { PDFDocument, StandardFonts } from 'pdf-lib';

if (process.env.CLANDEV_WEB_TEST) {
  test('mobile web registration, workspace, creation and preview', {timeout:90000}, async()=>{
    const {exercise}=await import(process.env.CLANDEV_WEB_TEST);
    await exercise({codes,dispatch:(url,options)=>mf.dispatchFetch(url,options)});
  });
}

const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
const directory = mkdtempSync(join(tmpdir(), 'clandev-worker-'));
const codes = new Map();
const origin = 'https://worker.test';
let mf, session, modelId, ai;
const liveProvider = process.env.CLANDEV_LIVE_TOKENROUTER === '1';
const recordedPlan = process.env.CLANDEV_REPLAY_PLAN;
const visionFixture = process.env.CLANDEV_LOCAL_VISION_TEST === '1';
let visionInference;

async function outbound(req) {
  const url = new URL(req.url);
  if (url.hostname === 'cloudflare-dns.com') {
    return Response.json({ Answer: url.searchParams.get('type') === 'A' ? [{ type: 1, data: '1.1.1.1' }] : [] });
  }
  if (url.hostname === 'api.resend.com') {
    const { to, text } = await req.json();
    codes.set(to[0], text.match(/\b\d{6}\b/)[0]);
    return Response.json({ id: 'local' });
  }
  if (liveProvider && url.origin === 'https://api.tokenrouter.com' && url.pathname === '/v1/chat/completions') {
    const payload = await req.json();
    assert.equal(payload.model, 'deepseek/deepseek-v4.1-flash-1214-free');
    // Only the explicit live test enters this branch. It submits a synthetic workspace.
    const live = await fetch(url,{method:'POST',headers:{
      Authorization:'Bearer '+process.env.CLANDEV_LIVE_PROVIDER_KEY,'Content-Type':'application/json',
    },body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(75000)});
    return new Response(live.body,{status:live.status,headers:{'Content-Type':live.headers.get('content-type') || '',
      'Retry-After':live.headers.get('retry-after') || ''}});
  }
  if (visionFixture && url.hostname === 'vision-fixture.test') {
    return Response.json(await visionInference(await req.json()));
  }
  if (url.hostname === 'model.test' && ai) {
    const payload = await req.json();
    const { messages, stream } = payload;
    const content = await ai(messages,payload);
    if (content instanceof Response) return content;
    if (!stream) return Response.json({ choices: [{ message: { content } }] });
    const chunks = [content.slice(0, 4), content.slice(4)];
    return new Response(chunks.map(text =>
      'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n'
    ).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  }
  return new Response('Unexpected external request', { status: 502 });
}

before(async () => {
  execFileSync('node_modules/.bin/wrangler', ['deploy', '--dry-run', '--outdir', directory], {
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true',
      WRANGLER_LOG_PATH: join(directory, 'build.log') },
  });
  if (visionFixture) {
    writeFileSync(join(directory,'vision-worker.js'),`
      import worker,{Workspace as Base,Accounts} from './worker.js';
      export {Accounts};
      export class Workspace extends Base {
        constructor(ctx,env) {
          const AI = {run:async (model,payload) => (await fetch('https://vision-fixture.test/run',{
            method:'POST',body:JSON.stringify({model,payload})
          })).json()};
          super(ctx,{...env,AI});
        }
      }
      export default worker;
    `);
  }
  const options = convertV4MiniflareOptions({
    cf: false,
    modules: visionFixture ? ['vision-worker.js','worker.js'].map(path=>({type:'ESModule',path:join(directory,path)})) : true,
    scriptPath: join(directory,'worker.js'), modulesRoot: directory,
    compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
    durableObjects: Object.fromEntries(config.durable_objects.bindings.map(({ name, class_name }) =>
      [name, { className: class_name, useSQLite: true }])),
    d1Databases: ['DB'], ratelimits: { AUTH_LIMIT: { namespace_id: '1', simple: { limit: 100, period: 60 } } },
    bindings: { ...config.vars, WORKSPACE_KEY: 'local-test-only', RESEND_API_KEY: 'local-test-only',
      ...(visionFixture && {FREE_VISION_DAILY_IMAGES:'3'}),
      ...(liveProvider && process.env.CLANDEV_LIVE_AGENT_MODE && {DEFAULT_AI_AGENT_MODE:process.env.CLANDEV_LIVE_AGENT_MODE}),
      DEFAULT_AI_BASE_URL: liveProvider ? 'https://api.tokenrouter.com/v1' : 'https://model.test/v1',
      DEFAULT_AI_API_KEY: 'local-test-only' },
    outboundService: outbound,
  });
  mf = new Miniflare(options);
  const db = await mf.getD1Database('DB');
  const sql = readFileSync('migrations/0001_accounts.sql', 'utf8');
  await db.batch(sql.split(';').filter(s => s.trim()).map(s => db.prepare(s)));
  session = await register('local@example.test');
  modelId = session.user.id;
});

after(async () => {
  await mf?.dispose();
  rmSync(directory, { recursive: true, force: true });
});

function send(path, method = 'GET', data, token = session?.access_token) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (data instanceof FormData) return mf.dispatchFetch(origin + '/api/v1' + path, { method, headers, body: data });
  if (data) headers['Content-Type'] = 'application/json';
  return mf.dispatchFetch(origin + '/api/v1' + path, { method, headers, body: JSON.stringify(data) });
}

async function request(path, method = 'GET', data, status = 200, token) {
  const res = await send(path, method, data, token);
  const text = await res.text();
  assert.equal(res.status, status, method + ' ' + path + ' returned ' + res.status + ' ' + text.slice(0, 150));
  return text ? JSON.parse(text) : null;
}

async function register(email) {
  const credentials = { email, password: 'testonly123' };
  await request('/auth/register/request', 'POST', credentials, 200, null);
  return request('/auth/register/verify', 'POST', { email, code: codes.get(email) }, 200, null);
}

test('local D1, Durable Objects, registration, login and session rotation', async () => {
  assert.equal((await request('/health')).status, 'ok');
  assert.equal((await request('/auth/me')).email, 'local@example.test');
  const email = 'second@example.test';
  const other = await register(email);
  assert.equal('password_hash' in other.user, false);
  await request('/auth/register/verify', 'POST', { email, code: codes.get(email) }, 409);
  const pair = await request('/auth/login', 'POST', { email, password: 'testonly123' });
  const refresh = { refresh_token: pair.refresh_token };
  const rotated = await request('/auth/refresh', 'POST', refresh);
  await request('/auth/refresh', 'POST', refresh, 401);
  await request('/auth/me', 'GET', undefined, 401, pair.access_token);
  await request('/auth/logout', 'POST', {}, 204, rotated.access_token);
  await request('/auth/me', 'GET', undefined, 401, rotated.access_token);
  const memory = await request('/memories', 'POST', { content: 'private' }, 201);
  assert.deepEqual(await request('/memories', 'GET', undefined, 200, other.access_token), []);
  await request('/memories/' + memory.id, 'DELETE', undefined, 204);
});

test('project files are scoped, keep whitespace, and round trip through ZIP', async () => {
  const p = await request('/code/projects', 'POST', { name: 'Demo', template: 'web' }, 201);
  const root = '/code/projects/' + p.id;
  assert.equal(p.file_count, 4);
  const other = await request('/code/projects', 'POST', { name: 'Python', template: 'python' }, 201);
  const file = await request(root + '/files', 'POST', { path: './src/sample.js', content: '  x\n' }, 201);
  assert.equal(file.path, 'src/sample.js');
  assert.equal(file.language, 'javascript');
  await request(root + '/files', 'POST', { path: 'src/sample.js' }, 409);
  await request(root + '/files', 'POST', { path: '../x' }, 400);
  await request('/code/projects/' + other.id + '/files/' + file.id, 'DELETE', undefined, 404);
  const zip = await request(root + '/export', 'POST');
  const response = await mf.dispatchFetch(origin + zip.content_url);
  assert.equal(response.status, 200);
  assert.equal(strFromU8(unzipSync(new Uint8Array(await response.arrayBuffer()))[file.path]), '  x\n');
  await request(root + '/files/' + file.id, 'DELETE', undefined, 204);
  assert.equal((await request(root)).file_count, 4);
  assert.equal((await request('/code/runtime')).enabled, false);
  await request(root + '/run', 'POST', { entry_path: 'app.js' }, 400);
  await request(root, 'DELETE', undefined, 204);
  await request(root, 'GET', undefined, 404);
});

async function readEvents(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const text = await response.text();
  return text.trim().split('\n\n').map(block => {
    const [event, data] = block.split('\n');
    return { event: event.slice(7), ...JSON.parse(data.slice(6)) };
  });
}

test('chat streams text and saves messages in the workspace', { timeout: 15000 }, async () => {
  ai = () => 'Halo dari simulasi.';
  const chat = await request('/chats', 'POST', { title: null }, 201);
  const root = '/chats/' + chat.id;
  const input = { config_id: modelId, content: 'Halo', attachment_ids: [], options: {} };
  const events = await readEvents(await send(root + '/messages', 'POST', input));
  assert.equal(events.filter(e => e.event === 'delta').map(e => e.text).join(''), 'Halo dari simulasi.');
  assert.equal(events.at(-1).event, 'done');
  assert.equal(events.at(-1).chat.message_count, 2);
  assert.deepEqual((await request(root)).messages.map(m => m.content), ['Halo', 'Halo dari simulasi.']);
});

test('assistant proposals require deletion approval, preserve edits, and roll back atomically', async () => {
  const p = await request('/code/projects', 'POST', { name: 'Project', template: 'web' }, 201);
  const root = '/code/projects/' + p.id;
  const file = (await request(root + '/files')).find(f => f.path === 'styles.css');
  ai = () => JSON.stringify({ explanation: 'Change styles', changes: [
    { path: 'README.md', action: 'delete' }, { path: file.path, action: 'update', content: 'body {}' },
    { path: 'notes.md', action: 'create', content: 'Notes' },
  ] });
  const set = await request(root + '/assist', 'POST', { prompt: 'Change styles', model_config_id: modelId });
  const path = '/code/changesets/' + set.id;
  assert.deepEqual((await request(path + '/apply', 'POST', {}, 409)).detail.files, ['README.md']);
  const edit = content => request(root + '/files/' + file.id, 'PUT', { content });
  await edit('Saved by user');
  await request(path + '/apply', 'POST', { approve_destructive: true }, 409);
  assert.ok((await request(root + '/files')).some(f => f.path === 'README.md'));
  await edit(file.content);
  assert.equal((await request(path + '/apply', 'POST', { approve_destructive: true })).status, 'applied');
  assert.ok((await request(root + '/files')).some(f => f.path === 'notes.md'));
  assert.equal((await request(path + '/undo', 'POST')).status, 'undone');
  assert.equal((await request(root + '/files')).find(f => f.path === file.path).content, file.content);
  await request(path + '/undo', 'POST', {}, 409);
});

async function startRun(prompt, template = 'web') {
  const project = await request('/code/projects', 'POST', { name: 'Task', template }, 201);
  const root = '/code/projects/' + project.id;
  const run = await request(root + '/agent/runs', 'POST', { prompt, model_config_id: modelId }, 201);
  assert.equal(run.status, 'queued');
  return { root, run, path: '/code/agent/runs/' + run.id };
}

test('alarm runs the agent, repairs JavaScript, persists deltas and resumes SSE by sequence', { timeout: 20000 }, async () => {
  let attempts = 0;
  ai = messages => {
    if (messages[0].content.includes('Plan up to')) {
      return JSON.stringify({ summary: 'Edit JS', operations: [{ action: 'update', path: 'app.js', instruction: 'Set x' }] });
    }
    return ++attempts === 1 ? 'const x = ;' : 'const x = 1;\n';
  };
  const { path, root, run } = await startRun('Edit JS');
  const events = await readEvents(await send(path + '/events'));
  assert.equal(events.at(-1).event, 'end');
  assert.equal(events.at(-1).status, 'waiting_approval');
  assert.equal(attempts, 2);
  assert.equal(events[0].status, 'queued');
  assert.ok(events.some(e => e.activity === 'debugging'));
  assert.ok(events.some(e => e.kind === 'delta' && e.data.path === 'app.js'));
  const saved = await request(path);
  assert.equal(saved.iterations, 2);
  assert.equal(saved.files[0].path, 'app.js');
  assert.equal(saved.last_event_seq, events.length - 1);
  const replay = await readEvents(await send(path + '/events?after_seq=2'));
  assert.deepEqual(replay.slice(0, -1), events.slice(2, -1));
  const set = (await request(root + '/changesets'))[0];
  assert.equal(set.agent_run_id, run.id);
  assert.equal(set.id, saved.changeset_id);
  await request('/code/changesets/' + set.id + '/apply', 'POST', {});
  assert.equal((await request(path)).status, 'completed');
  const js = (await request(root + '/files')).find(f => f.path === 'app.js');
  assert.equal(js.content, 'const x = 1;\n');
  await request(path + '/cancel', 'POST', {}, 409);
  await request(root, 'DELETE', undefined, 204);
  await request(path, 'GET', undefined, 404);
});

test('cancelling a pending deletion rejects the proposal, retry creates a new task', { timeout: 20000 }, async () => {
  ai = () => JSON.stringify({ summary: 'Delete', operations: [{ action: 'delete', path: 'README.md' }] });
  const { path, root, run } = await startRun('Delete readme', 'blank');
  await readEvents(await send(path + '/events'));
  assert.equal((await request(path)).requires_approval, true);
  assert.equal((await request(path + '/cancel', 'POST')).status, 'cancelled');
  assert.equal((await request(root + '/changesets'))[0].status, 'rejected');
  assert.equal((await request(root + '/files')).length, 1);
  ai = () => JSON.stringify({ summary: 'No changes', operations: [] });
  const retry = await request(path + '/retry', 'POST', {}, 201);
  assert.equal(retry.retry_of, run.id);
  const events = await readEvents(await send('/code/agent/runs/' + retry.id + '/events'));
  assert.equal(events.at(-1).status, 'completed');
});

test('Drop Doc maps an uploaded file and exports a downloadable document', { timeout: 15000 }, async () => {
  ai = () => JSON.stringify({ sections: [{ block_ids: ['b0'], label: 'Name', content: 'Dina' }] });
  const form = new FormData();
  form.append('file', new File(['Name: {{name}}'], 'template.txt'));
  form.append('name', 'Profile');
  const template = await request('/templates', 'POST', form, 201);
  const source = new FormData();
  source.append('file', new File(['Name: Dina'], 'source.txt'));
  const file = await request('/files?kind=drop_source', 'POST', source, 201);
  const input = { source_file_id: file.id, template_id: template.id, model_config_id: modelId };
  const job = await request('/drop-doc/jobs', 'POST', input, 202);
  const path = '/drop-doc/jobs/' + job.id;
  for (let i = 0; i < 40; i++) {
    const state = await request(path);
    if (['ready', 'failed'].includes(state.status)) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal((await request(path)).result.sections[0].content, 'Dina');
  const output = await request(path + '/export', 'POST', { format: 'docx' });
  const response = await mf.dispatchFetch(origin + output.content_url);
  const doc = unzipSync(new Uint8Array(await response.arrayBuffer()));
  assert.match(strFromU8(doc['word/document.xml']), /Dina/);
  const pdf = await request(path + '/export', 'POST', { format: 'pdf' });
  const bytes = await (await mf.dispatchFetch(origin + pdf.content_url)).arrayBuffer();
  assert.equal(strFromU8(new Uint8Array(bytes, 0, 5)), '%PDF-');
  const imported = new FormData();
  imported.append('name', 'PDF import');
  imported.append('file', new File([bytes], 'copy.pdf', { type: 'application/pdf' }));
  const copy = await request('/templates', 'POST', imported, 201);
  assert.match(copy.extracted_text_preview, /Dina/);
});

test('Drop Doc preserves PDF pages, native filenames and private follow-up context', {timeout:20000}, async()=>{
  const pdf=await PDFDocument.create();
  const font=await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText('Reference DOC-QA-2748',{font,size:18,x:20,y:700});
  pdf.addPage().drawText('Page two count is 51',{font,size:18,x:20,y:700});
  const bytes=await pdf.save();
  const name='工場の安全点検と設備検証'.repeat(5)+'.pdf';
  const path='/files?kind=drop_source&upload_id=document-fixture-2026-0001';
  const upload=()=>{
    const form=new FormData();
    form.append('file',new File([bytes],'document.pdf',{type:'application/pdf'}));
    form.append('original_name',name);
    return form;
  };
  const received=await send(path,'POST',upload());
  assert.equal(received.status,201);
  assert.match(received.headers.get('x-request-id'),/^[a-f\d-]{36}$/);
  const file=await received.json();
  assert.equal(file.original_name,name);
  assert.equal(file.document.page_count,2);
  assert.equal('document_chunks' in file,false);
  assert.equal((await request(path,'POST',upload(),201)).id,file.id);
  const other=await register('document-isolation@example.test');
  await request('/files/'+file.id,'GET',undefined,404,other.access_token);
  ai = messages=>{
    const {source}=JSON.parse(messages.at(-1).content);
    assert.deepEqual(source.map(chunk=>chunk.reference),['Page 1','Page 2']);
    assert.match(source[0].text,/DOC-QA-2748/);
    assert.match(source[1].text,/51/);
    return JSON.stringify({sections:[{block_ids:['b0'],content:'Reference DOC-QA-2748 [D1]',source_excerpt:'invented quote'}]});
  };
  const job=await request('/drop-doc/jobs','POST',{source_file_id:file.id,model_config_id:modelId},202);
  const jobPath='/drop-doc/jobs/'+job.id;
  let state=job;
  for (let i=0;i<40 && state.status!=='ready' && state.status!=='failed';i++) {
    await new Promise(resolve=>setTimeout(resolve,100));
    state=await request(jobPath);
  }
  assert.equal(state.status,'ready',state.error);
  assert.equal(state.result.sections[0].source_excerpt,null);
  ai = messages=>{
    const {excerpts}=JSON.parse(messages.at(-1).content);
    assert.match(excerpts.find(item=>item.reference==='Page 2').text,/51/);
    return '51 [D2] [D999]';
  };
  const answer=await request(jobPath+'/questions','POST',{question:'What count is on page two?'},201);
  assert.equal(answer.answer.trim(),'51 [D2]');
  assert.equal((await request(jobPath)).questions[0].id,answer.id);
  await request(jobPath+'/questions','POST',{question:'What count?'},404,other.access_token);
});

test('custom model supports chat fallback and keeps the API key out of responses', { timeout: 15000 }, async () => {
  const input = {
    name: 'Local', provider: 'openai_compatible', base_url: 'https://model.test/v1',
    api_key: 'fake-key-for-tests', model_id: 'local', capabilities: ['code'],
  };
  const model = await request('/ai-configs', 'POST', input, 201);
  assert.ok(model.has_api_key);
  assert.equal('cipher' in model || 'api_key' in model, false);
  const list = await request('/ai-configs');
  assert.equal(list[0].id, modelId);
  assert.equal(list[0].is_system, true);
  assert.equal(JSON.stringify(list).includes(input.api_key), false);
  ai = () => JSON.stringify({ explanation: 'Answer only', changes: [] });
  const p = await request('/code/projects', 'POST', { name: 'Test' }, 201);
  const task = { model_config_id: model.id, prompt: 'Explain README' };
  const run = await request('/code/projects/' + p.id + '/agent/runs', 'POST', task, 201);
  assert.equal(run.mode, 'chat');
  const events = await readEvents(await send('/code/agent/runs/' + run.id + '/events'));
  assert.equal(events.at(-1).status, 'completed');
  assert.ok(events.some(e => e.summary === 'Answer only'));
  assert.equal(events.some(e => e.activity === 'testing'), false);
});

test('failed validation stops after three iterations without committing an edit', { timeout: 15000 }, async () => {
  ai = messages => messages[0].content.includes('Plan up to')
    ? JSON.stringify({ operations: [{ action: messages[1].content.includes('broken.js') ? 'update' : 'create', path: 'broken.js' }] })
    : 'const = ;';
  const { path, root } = await startRun('Test validation');
  const events = await readEvents(await send(path + '/events'));
  assert.equal(events.at(-1).status, 'failed');
  const run = await request(path);
  assert.equal(run.error, 'tests_failed');
  assert.equal(run.iterations, 3);
  assert.equal(run.changeset_id, null);
  assert.deepEqual(await request(root + '/changesets'), []);
  assert.equal((await request(root)).file_count, 4);
});

test('stopping an active run keeps late provider responses out of the workspace', { timeout: 15000 }, async () => {
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  ai = async () => {
    started.resolve();
    return reply.promise;
  };
  const { path, root } = await startRun('Pause the planner');
  try {
    await started.promise;
    assert.equal((await request(path)).status, 'running');
    assert.equal((await request(path + '/cancel', 'POST')).status, 'cancelled');
  } finally {
    reply.resolve(JSON.stringify({ operations: [{ action: 'delete', path: 'README.md' }] }));
  }
  const events = await readEvents(await send(path + '/events'));
  assert.equal(events.at(-1).status, 'cancelled');
  assert.deepEqual(await request(root + '/changesets'), []);
  assert.equal((await request(root)).file_count, 4);
});

test('chat history and project files survive logout and signing back in', async () => {
  const email = 'returning@example.test';
  const account = await register(email);
  const token = account.access_token;
  const chat = await request('/chats', 'POST', { title: 'Saved' }, 201, token);
  const p = await request('/code/projects', 'POST', { name: 'Saved', template: 'python' }, 201, token);
  const path = '/code/projects/' + p.id + '/files';
  const files = await request(path, 'GET', undefined, 200, token);
  await request('/auth/logout', 'POST', {}, 204, token);
  await request(path, 'GET', undefined, 401, token);
  await request(path, 'GET', undefined, 404);
  const fresh = await request('/auth/login', 'POST', { email, password: 'testonly123' });
  assert.deepEqual(await request(path, 'GET', undefined, 200, fresh.access_token), files);
  assert.equal((await request('/chats', 'GET', undefined, 200, fresh.access_token))[0].id, chat.id);
});

test('template registry creates real files and retries creation without duplicating projects', async () => {
  const list = await request('/code/templates');
  assert.equal(new Set(list.map(item=>item.id)).size,48);
  for (const item of list) {
    const input = {name:'Demo '+item.name,template:item.id,request_id:'template-'+item.id};
    const project = await request('/code/projects','POST',input,201);
    const root = '/code/projects/'+project.id;
    const files = await request(root+'/files');
    assert.deepEqual(files.map(f=>f.path).sort(),item.paths.sort());
    assert.ok(files.find(f=>f.path===item.entry)?.content.trim());
    for (const f of files.filter(f=>f.path.endsWith('.json'))) JSON.parse(f.content);
    if (item.id==='react') {
      assert.equal((await request('/code/projects','POST',input,201)).id,project.id);
      const file = files.find(f=>f.path==='src/main.jsx');
      const path = root+'/files/'+file.id;
      const move = {expected_revision:file.revision,content:file.content,path:'src/App.jsx'};
      const saved = await request(path,'PUT',move);
      assert.equal(saved.path,move.path);
      await request(path,'PUT',move,409);
      await request(path+'?expected_revision='+file.revision,'DELETE',undefined,409);
      await request(root+'/files','POST',{path:'secrets.json',content:'{}'},201);
      const zip = await request(root+'/export','POST');
      const data = unzipSync(new Uint8Array(await (await mf.dispatchFetch(origin+zip.content_url)).arrayBuffer()));
      assert.equal(strFromU8(data[move.path]),file.content);
      assert.ok(data['package.json']);
      assert.ok(!data['secrets.json']);
    }
    await request(root,'DELETE',undefined,204);
  }
});

test('agent logs safe HTTP errors, bounds rate-limit retries, never persists provider body',async()=>{
  let count=0;
  ai=()=>{ count++; return new Response('private error body',{status:429}); };
  const {path}=await startRun('test limit','blank');
  const events=await readEvents(await send(path+'/events'));
  const run=await request(path);
  assert.equal(count,2);
  assert.equal(run.error,'provider_rate_limited');
  assert.ok(run.recoverable);
  assert.ok(run.logs.some(log=>log.http_status===429 && log.scope==='planning'));
  assert.ok(run.correlation_id);
  assert.ok(!JSON.stringify(events).includes('private error body'));
});

test('invalid JSON retries, then exact patches and a nested file support individual and full rollback',async()=>{
  let calls=0;
  ai=()=>++calls===1?'invalid plan':JSON.stringify({summary:'Two edits',operations:[
    {action:'patch',path:'README.md',find:'# Task',replace:'# Changed'},
    {action:'create',path:'lib/app.js',content:'const ready = true;'},
  ]});
  const {path,root}=await startRun('Edit two files','blank');
  await readEvents(await send(path+'/events'));
  const run=await request(path);
  assert.equal(run.status,'waiting_approval');
  assert.equal(calls,2);
  assert.ok(run.logs.some(entry=>entry.message.includes('invalid_json')));
  const url='/code/changesets/'+run.changeset_id;
  const set=await request(url+'/apply','POST',{});
  const id=set.changes.find(ch=>ch.path==='lib/app.js').id;
  const partial=await request(url+'/undo','POST',{change_id:id});
  assert.equal(partial.status,'applied');
  assert.equal((await request(root+'/files')).length,1);
  assert.match((await request(root+'/files'))[0].content,/^# Changed/);
  await request(url+'/undo','POST',{});
  assert.match((await request(root+'/files'))[0].content,/^# Task/);
});

test('invalid operations and paths fail closed with no file changes',async()=>{
  for (const operation of [{action:'delete',path:'../other'},{action:'shell',path:'test'}]) {
    ai=()=>JSON.stringify({operations:[operation]});
    const {path,root}=await startRun('Reject invalid operation','blank');
    await readEvents(await send(path+'/events'));
    const run=await request(path);
    assert.equal(run.status,'failed');
    assert.ok(run.logs.length && run.error);
    assert.equal((await request(root+'/files')).length,1);
    assert.equal((await request(root+'/changesets')).length,0);
  }
});

test('vision gate, image signature, multipart documents, inference payload, history, and attachment ownership',async()=>{
  const url='/files?kind=attachment';
  async function upload(name,bytes,status=201){
    const form=new FormData();
    form.append('file',new File([bytes],name));
    return request(url,'POST',form,status);
  }
  await upload('photo.png','bad signature',400);
  const bytes=readFileSync('../../apps/mobile/assets/brand/clandev-mark.png');
  const image=await upload('photo.png',bytes);
  const doc=await upload('note.txt','document content');
  const other=await register('files@example.test');
  await request('/files/'+image.id,'GET',undefined,404,other.access_token);
  const chat=await request('/chats','POST',{},201);
  const path='/chats/'+chat.id+'/messages';
  const input={content:'read',config_id:modelId,attachment_ids:[image.id,doc.id]};
  assert.equal((await request(path,'POST',input,400)).code,'vision_not_supported');
  const vision=await request('/ai-configs','POST',{name:'Vision',provider:'openai_compatible',
    model_id:'fixture',base_url:'https://model.test/v1',api_key:'fixture-key',capabilities:['vision']},201);
  input.config_id=vision.id;
  let payload;
  ai=messages=>{ payload=messages; return 'fixture'; };
  await readEvents(await send(path,'POST',input));
  const content=payload.at(-1).content;
  assert.match(content[0].text,/document content/);
  assert.equal(content[1].image_url.url,'data:image/png;base64,'+bytes.toString('base64'));
  await request('/files/'+image.id,'DELETE',undefined,409);
  await readEvents(await send(path,'POST',{...input,attachment_ids:[]}));
  assert.deepEqual(payload[1].content,content);
});

test('provider flower project stages, applies, checks and reverts the actual reply',
  {skip:!liveProvider && !recordedPlan,timeout:300000}, async()=>{
    if (liveProvider) assert.ok(process.env.CLANDEV_LIVE_PROVIDER_KEY);
    else ai=()=>readFileSync(recordedPlan,'utf8');
    const {path,root} = await startRun('coba buatin sample html dengan animasi bunga mekar.','blank');
    await readEvents(await send(path+'/events'));
    const run = await request(path);
    const metadata = run.logs.map(({scope,stage,strategy,provider,model,parameters,code,provider_code,http_status,duration_ms,output_tokens,reasoning_tokens})=>
      ({scope,stage,strategy,provider,model,parameters,code,provider_code,http_status,duration_ms,output_tokens,reasoning_tokens}));
    console.log(JSON.stringify({status:run.status,error:run.error,iterations:run.iterations,metadata}));
    assert.equal(run.status,'waiting_approval');
    assert.ok(run.steps.some(step=>step.activity==='testing' && step.status==='completed'));
    const before = await request(root+'/files');
    const setUrl = '/code/changesets/'+run.changeset_id;
    await request(setUrl+'/apply','POST',{});
    const files = await request(root+'/files');
    for (const target of ['index.html','styles.css','app.js']) {
      assert.ok(files.find(file=>file.path===target)?.content,target);
    }
    if (process.env.CLANDEV_LIVE_OUTPUT) {
      mkdirSync(process.env.CLANDEV_LIVE_OUTPUT,{recursive:true});
      for (const target of ['index.html','styles.css','app.js']) {
        writeFileSync(join(process.env.CLANDEV_LIVE_OUTPUT,target),files.find(file=>file.path===target).content);
      }
    }
    await request(setUrl+'/undo','POST',{});
    assert.deepEqual((await request(root+'/files')).map(f=>[f.path,f.content]),before.map(f=>[f.path,f.content]));
  });

test('auxiliary image route preserves real bytes, history and quota across text fallback',
  {skip:!visionFixture,timeout:15000}, async()=>{
    const model = await request('/ai-configs/'+modelId);
    assert.equal(model.execution.image.mode,'auxiliary');
    const bytes = readFileSync('../../apps/mobile/assets/brand/clandev-mark.png');
    const upload = async name => {
      const form = new FormData();
      form.append('file',new File([bytes],name));
      return request('/files?kind=attachment','POST',form,201);
    };
    const first = await upload('test-picture.png');
    const second = await upload('test-picture-2.png');
    const chat = await request('/chats','POST',{},201);
    const root = '/chats/'+chat.id;
    const observation = 'Synthetic observation used only by the integration fixture';
    const fallbackModel = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
    const assertTextContext = messages => {
      const transcript = JSON.stringify(messages);
      assert.ok(!transcript.includes('data:image/'));
      assert.ok(transcript.includes(observation));
    };
    let calls = 0;
    let fallbackCalls = 0;
    visionInference = ({model,payload})=>{
      if (model === fallbackModel) {
        fallbackCalls++;
        assertTextContext(payload.messages);
        return {response:'Fixture fallback answer'};
      }
      assert.equal(model,'@cf/meta/llama-3.2-11b-vision-instruct');
      assert.equal(payload.image,'data:image/png;base64,'+bytes.toString('base64'));
      assert.ok(payload.messages[1].content);
      calls++;
      if (calls === 3) return {response:''};
      return {response:observation};
    };
    ai = messages => {
      assertTextContext(messages);
      return 'Fixture answer';
    };
    const sent = await readEvents(await send(root+'/messages','POST',{
      config_id:modelId,content:'',attachment_ids:[first.id,second.id],
    }));
    assert.ok(sent.some(item=>item.event==='activity' && item.stage==='analyzing_images'));
    const done = sent.find(item=>item.event==='done').message;
    assert.equal(done.vision_route.mode,'auxiliary');
    assert.equal(calls,2);
    const redo = await readEvents(await send(root+'/regenerate','POST',{config_id:modelId,message_id:done.id}));
    assert.equal(redo.find(item=>item.event==='done').message.status,'complete');
    assert.equal(calls,2);
    let primaryCalls = 0;
    ai = messages => {
      primaryCalls++;
      assertTextContext(messages);
      return Response.json({error:{code:'bad_response_status_code'}},{status:429});
    };
    const followUp = await readEvents(await send(root+'/messages','POST',{
      config_id:modelId,content:'Follow up on the images.',
    }));
    const reply = followUp.find(item=>item.event==='done').message;
    assert.equal(reply.status,'complete');
    assert.equal(reply.content,'Fixture fallback answer');
    assert.deepEqual(reply.fallback_route,{provider:'workers_ai',model:fallbackModel});
    assert.equal(primaryCalls,1);
    assert.equal(fallbackCalls,1);
    assert.equal(calls,2);
    assert.ok(!(await request(root)).messages.some(message=>Object.hasOwn(message,'visual_context')));
    const third = await upload('test-picture-3.png');
    const failure = await readEvents(await send(root+'/messages','POST',{
      config_id:modelId,content:'Try this image',attachment_ids:[third.id],
    }));
    const failed = failure.find(item=>item.event==='done').message;
    assert.equal(failed.error_text,'vision_incomplete');
    const quota = await readEvents(await send(root+'/regenerate','POST',{config_id:modelId,message_id:failed.id}));
    assert.equal(quota.find(item=>item.event==='done').message.error_text,'vision_quota_exceeded');
    assert.equal(calls,3);
  });

test('attachment upload id is scoped and idempotent without duplicate file records',async()=>{
  const path = '/files?kind=attachment&upload_id=fixture-unique-upload-0001';
  const form = (text)=>{
    const data = new FormData();
    data.append('file',new File([text],'notes.txt'));
    return data;
  };
  const first = await request(path,'POST',form('content'),201);
  const repeated = await request(path,'POST',form('content'),201);
  assert.equal(first.id,repeated.id);
  assert.equal('upload_id' in repeated,false);
  assert.equal((await request(path,'POST',form('other content'),409)).code,'upload_conflict');
  const other = await register('upload@example.test');
  const otherFile = await request(path,'POST',form('content'),201,other.access_token);
  assert.notEqual(otherFile.id,first.id);
  await request('/files/'+first.id,'DELETE',undefined,204);
  await request('/files/'+otherFile.id,'DELETE',undefined,204,other.access_token);
});
