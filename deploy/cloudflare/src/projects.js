import { strToU8, zipSync } from 'fflate/browser';
import { empty, fail, field, json, now, uuid } from './common.js';
import { publicFile, saveFile } from './files.js';
import web from './starters.json' with { type: 'json' };

const languages = new Map(Object.entries({
  js: 'javascript', jsx: 'javascript', cjs: 'javascript', mjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', html: 'html', htm: 'html', css: 'css',
  json: 'json', py: 'python', md: 'markdown', sql: 'sql', sh: 'bash', yaml: 'yaml', yml: 'yaml',
}));

export function projectPath(raw) {
  if (typeof raw !== 'string') fail(400, 'invalid_path');
  const path = raw.trim().replaceAll('\\', '/').replace(/^(?:\.\/)+/, '').replace(/\/{2,}/g, '/');
  if (path.length > 300 || path.split('/').some(p => !/^[a-zA-Z0-9_@+-][a-zA-Z0-9_.@+() -]{0,80}$/.test(p))) {
    fail(400, 'invalid_path');
  }
  return path;
}

function write(store, project, path, content, file) {
  if (typeof content !== 'string' || content.length > 500000) fail(422, 'validation_error');
  if (!file && project.file_count >= 500) fail(413, 'too_many_files');
  const language = languages.get(path.split('.').pop().toLowerCase()) || 'text';
  if (!file) project.file_count++;
  return store.put('project_file', { ...file, path, content, language }, project.id);
}

export function createProject(store, input) {
  const name = field(input.name, 160);
  const description = field(input.description ?? '', 2000, false);
  const template = input.template ?? 'blank';
  if (!['web', 'python', 'blank'].includes(template)) fail(422, 'validation_error');
  const files = { 'README.md': '# ' + name + '\n\n' + (description || 'Created in ClandevAgent Code.') + '\n' };
  if (template === 'web') Object.assign(files, web);
  if (template === 'python') {
    files['main.py'] = 'def main() -> None:\n    print(' + JSON.stringify('Hello from ' + name + '!') +
      ')\n\n\nif __name__ == "__main__":\n    main()\n';
  }
  return store.atomic(() => {
    const project = store.put('project', { name, description, file_count: 0 });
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
    for (const kind of ['agent_run', 'project_file', 'changeset']) store.clear(kind, project.id);
    store.del('project', project.id);
  });
  for (const { id } of runs) c.active.get(id)?.ctrl.abort();
  return empty();
}

export function projectFiles(store, project) {
  return store.list('project_file', project.id).sort((a, b) => a.path.localeCompare(b.path));
}

export function editFiles({ store, method }, project, id, input) {
  const files = projectFiles(store, project);
  if (!id && method === 'GET') return json(files);
  return store.atomic(() => {
    let result;
    if (!id && method === 'POST') {
      const path = projectPath(input.path);
      if (files.some(f => f.path === path)) fail(409, 'file_exists');
      result = write(store, project, path, input.content ?? '');
    } else if (id && ['PUT', 'DELETE'].includes(method)) {
      const file = files.find(f => f.id === id);
      if (!file) fail(404, 'file_not_found');
      if (method === 'PUT') result = write(store, project, file.path, input.content, file);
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
    entries[path] = strToU8(content);
    bytes += entries[path].length;
    if (bytes > 20 * 1024 * 1024) fail(413, 'file_too_large');
  }
  const name = project.name.replace(/[^\w. -]+/g, '_').slice(0, 80) + '.zip';
  const file = saveFile(c.store, zipSync(entries), name, 'application/zip', 'project_zip');
  return json(publicFile(c, file));
}

export function propose(store, projectId, task, original, staged, explanation, runId = null) {
  store.get('project', projectId);
  const changes = [];
  for (const path of new Set([...original.keys(), ...staged.keys()])) {
    const previous = original.get(path) ?? null;
    const next = staged.get(path) ?? null;
    if (previous === next) continue;
    const action = previous === null ? 'create' : next === null ? 'delete' : 'update';
    changes.push({ id: uuid(), path, action, previous_content: previous, new_content: next, status: 'pending' });
  }
  if (!changes.length && runId) return null;
  const set = {
    project_id: projectId, prompt: task.prompt, model_config_id: task.model_config_id,
    explanation, changes, status: 'proposed', requires_approval: changes.some(ch => ch.action === 'delete'),
    agent_run_id: runId, applied_at: null, undone_at: null,
  };
  return store.put('changeset', set, projectId);
}

export function resolveChanges(store, set, action, approved) {
  const undo = action === 'undo';
  if (set.status !== (undo ? 'applied' : 'proposed')) fail(409, 'invalid_changeset_state');
  if (action === 'apply' && set.requires_approval && approved !== true) {
    const files = set.changes.filter(ch => ch.action === 'delete').map(ch => ch.path);
    fail(409, 'approval_required', { files });
  }
  if (action !== 'reject') {
    const project = store.get('project', set.project_id);
    const files = new Map(projectFiles(store, project).map(f => [f.path, f]));
    for (const change of set.changes) {
      const { path, previous_content, new_content } = change;
      const current = files.get(path);
      const expected = undo ? new_content : previous_content;
      if ((current?.content ?? null) !== expected) fail(409, 'invalid_changeset_state', { files: [path] });
      const content = undo ? previous_content : new_content;
      if (content === null) {
        store.del('project_file', current.id);
        project.file_count--;
      } else write(store, project, path, content, current);
    }
    store.put('project', project);
    set[undo ? 'undone_at' : 'applied_at'] = now();
  }
  set.status = undo ? 'undone' : action === 'apply' ? 'applied' : 'rejected';
  for (const change of set.changes) change.status = undo ? 'reverted' : set.status;
  return store.put('changeset', set, set.project_id);
}
