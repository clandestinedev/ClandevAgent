import { strToU8, zipSync } from 'fflate/browser';
import { empty, fail, field, json, now, uuid } from './common.js';
import { publicFile, saveFile } from './files.js';
import templates from './templates.json' with { type: 'json' };

export const templateList = templates.map(({files,...metadata}) => ({...metadata,paths:['README.md',...Object.keys(files)]}));
const languages = new Map(Object.entries({
  c:'c',h:'c',cpp:'cpp',hpp:'cpp',cs:'csharp',java:'java',kt:'kotlin',swift:'swift',go:'go',rs:'rust',
  rb:'ruby',php:'php',dart:'dart',lua:'lua',zig:'zig',exs:'elixir',ex:'elixir',ps1:'powershell',toml:'toml',
  xml:'xml',vue:'vue',svelte:'svelte',astro:'astro',kts:'kotlin',csproj:'xml',
  js: 'javascript', jsx: 'javascript', cjs: 'javascript', mjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', html: 'html', htm: 'html', css: 'css',
  json: 'json', py: 'python', md: 'markdown', sql: 'sql', sh: 'bash', yaml: 'yaml', yml: 'yaml',
}));

export function sensitive(path, content) {
  return /(?:^|\/)(?:node_modules|__pycache__|dist|build|credentials(?:\.\w+)?|secrets?(?:\.\w+)?|id_rsa|id_ed25519|\.env(?!\.example$))(?:\/|$)|\.(?:pem|key|pfx|p12|jks|keystore|tmp|log|pyc)$/i.test(path)
    || /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}|ghp_\w{30,})|(?:api[_-]?key|password|access[_-]?token|secret)\s*["']?\s*[:=]\s*["'][^"'\r\n]{8,}["']/i.test(content);
}

export function projectPath(raw) {
  if (typeof raw !== 'string') fail(400, 'invalid_path');
  const path = raw.trim().replaceAll('\\', '/').replace(/^(?:\.\/)+/, '').replace(/\/{2,}/g, '/');
  if (path.length > 300 || path.split('/').some(p => !/^[a-zA-Z0-9_@+-][a-zA-Z0-9_.@+() -]{0,80}$/.test(p) ||
      /[. ]$|^(?:__proto__|constructor|prototype|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) {
    fail(400, 'invalid_path');
  }
  return path;
}

export function checkTree(paths) {
  const seen = new Set();
  const dirs = new Set();
  for (const path of paths) {
    const name = path.toLowerCase();
    if (seen.has(name) || dirs.has(name)) fail(409,'file_exists');
    seen.add(name);
    const pieces = name.split('/');
    while (pieces.length > 1) {
      pieces.pop();
      const dir = pieces.join('/');
      if (seen.has(dir)) fail(409,'file_exists');
      dirs.add(dir);
    }
  }
  if (seen.size > 500) fail(413,'too_many_files');
}

function write(store, project, path, content, file) {
  if (typeof content !== 'string' || content.length > 500000 || content.includes('\0')) fail(422, 'validation_error');
  if (!file && project.file_count >= 500) fail(413, 'too_many_files');
  const language = languages.get(path.split('.').pop().toLowerCase()) || 'text';
  if (!file) project.file_count++;
  return store.put('project_file', { ...file, path, content, language, revision:uuid() }, project.id);
}

export function createProject(store, input) {
  const name = field(input.name, 160);
  const description = field(input.description ?? '', 2000, false);
  const template = input.template ?? 'blank';
  if (/[\x00-\x1f]/.test(name)) fail(422,'validation_error');
  const spec=templates.find(item=>item.id===template);
  if (!spec) fail(422,'validation_error');
  const requestId=input.request_id && field(input.request_id,80);
  if (requestId) {
    const record=store.get('creation',requestId,false);
    if (record) return json(store.get('project',record.project_id),201);
  }
  const files = { 'README.md': '# ' + name + '\n\n' + (description || spec.description) + '\n\n' + spec.build + '\n', ...spec.files };
  return store.atomic(() => {
    const project = store.put('project', { name, description, template, file_count: 0 });
    if (requestId) store.put('creation',{id:requestId,project_id:project.id},project.id);
    for (const [path, content] of Object.entries(files)) write(store, project, path, content);
    return json(store.put('project', project), 201);
  });
}

export function deleteProject(c, project) {
  const { store } = c;
  const runs = store.sql.exec("SELECT id FROM records WHERE kind='agent_run' AND parent=?", project.id).toArray();
  store.atomic(() => {
    for (const { id } of runs) {
      store.clear('event', id);
      store.del('queue', id);
    }
    for (const kind of ['agent_run', 'project_file', 'changeset','creation']) store.clear(kind, project.id);
    store.del('project', project.id);
  });
  for (const { id } of runs) c.active.get(id)?.ctrl.abort();
  return empty();
}

export function projectFiles(store, project) {
  return store.list('project_file', project.id).sort((a, b) => a.path.localeCompare(b.path));
}

export function editFiles({ store, method, url }, project, id, input) {
  const files = projectFiles(store, project);
  if (!id && method === 'GET') return json(files);
  return store.atomic(() => {
    let result;
    if (!id && method === 'POST') {
      const path = projectPath(input.path);
      checkTree([...files.map(f=>f.path),path]);
      result = write(store, project, path, input.content ?? '');
    } else if (id && ['PUT', 'DELETE'].includes(method)) {
      const file = files.find(f => f.id === id);
      if (!file) fail(404, 'file_not_found');
      const expected = input.expected_revision ?? url.searchParams.get('expected_revision');
      if (expected && expected !== (file.revision || file.updated_at)) fail(409,'stale_file');
      if (method === 'PUT') {
        const path = input.path === undefined ? file.path : projectPath(input.path);
        checkTree(files.map(f=>f.id===id ? path : f.path));
        result = write(store, project, path, input.content, file);
      }
      else {
        store.del('project_file', id);
        project.file_count--;
      }
    } else fail(404, 'not_found');
    store.put('project', project);
    return result ? json(result, id ? 200 : 201) : empty();
  });
}

export function exportProject(c, project) {
  const entries = Object.create(null);
  let bytes = 0;
  for (const { path, content } of projectFiles(c.store, project)) {
    projectPath(path);
    if (sensitive(path,content)) continue;
    entries[path] = strToU8(content);
    bytes += entries[path].length;
    if (bytes > 20 * 1024 * 1024) fail(413, 'file_too_large');
  }
  if (!bytes) fail(400,'empty_file');
  const name = project.name.replace(/[^\w. -]+/g, '_').slice(0, 80) + '.zip';
  const file = saveFile(c.store, zipSync(entries), name, 'application/zip', 'project_zip');
  return json(publicFile(c, file));
}

export function propose(store, projectId, task, original, staged, explanation, runId = null) {
  store.get('project', projectId);
  checkTree(staged.keys());
  const changes = [];
  for (const path of new Set([...original.keys(), ...staged.keys()])) {
    const previous = original.get(path) ?? null;
    const next = staged.get(path) ?? null;
    if (previous === next) continue;
    projectPath(path);
    if (sensitive(path, previous || '') || sensitive(path, next || '')) fail(400, 'sensitive_content');
    if (next?.length > 500000) fail(413, 'file_too_large');
    const action = previous === null ? 'create' : next === null ? 'delete' : 'update';
    changes.push({ id: uuid(), path, action, previous_content: previous, new_content: next, status: 'pending' });
  }
  if (!changes.length && runId) return null;
  if (new TextEncoder().encode(JSON.stringify(changes)).length > 1800000) fail(413, 'file_too_large');
  const set = {
    project_id: projectId, prompt: task.prompt, model_config_id: task.model_config_id,
    explanation, changes, status: 'proposed', requires_approval: changes.some(ch => ch.action === 'delete'),
    agent_run_id: runId, applied_at: null, undone_at: null,
  };
  return store.put('changeset', set, projectId);
}

export function resolveChanges(store, set, action, approved, changeId) {
  const undo = action === 'undo';
  if (set.status !== (undo ? 'applied' : 'proposed')) fail(409, 'invalid_changeset_state');
  if (action === 'apply' && set.requires_approval && approved !== true) {
    const files = set.changes.filter(ch => ch.action === 'delete').map(ch => ch.path);
    fail(409, 'approval_required', { files });
  }
  if (action !== 'reject') {
    const project = store.get('project', set.project_id);
    const files = new Map(projectFiles(store, project).map(f => [f.path, f]));
    const selected = undo ? set.changes.filter(ch => ch.status === 'applied' && (!changeId || changeId === ch.id)) : set.changes;
    if (changeId && !selected.length) fail(409,'invalid_changeset_state');
    const paths = new Set(files.keys());
    for (const change of selected) {
      const { path, previous_content, new_content } = change;
      const current = files.get(path);
      const expected = undo ? new_content : previous_content;
      if ((current?.content ?? null) !== expected) fail(409, 'invalid_changeset_state', { files: [path] });
      const content = undo ? previous_content : new_content;
      change.status = undo ? 'reverted' : 'applied';
      if (content === null) {
        paths.delete(path);
        store.del('project_file', current.id);
        project.file_count--;
      } else {
        paths.add(path);
        write(store, project, path, content, current);
      }
    }
    checkTree(paths);
    store.put('project', project);
    set[undo ? 'undone_at' : 'applied_at'] = now();
  }
  set.status = undo ? (set.changes.some(ch=>ch.status==='applied') ? 'applied' : 'undone') :
    action === 'apply' ? 'applied' : 'rejected';
  if (action==='reject') for (const change of set.changes) change.status = 'rejected';
  return store.put('changeset', set, set.project_id);
}
