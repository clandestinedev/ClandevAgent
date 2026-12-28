import { fail, field, json, uuid } from './common.js';
import { resolveModel } from './models.js';
import { createProject, deleteProject, editFiles, exportProject, resolveChanges, templateList } from './projects.js';
import { assist } from './code-agent.js';
import { emit, events, finish, loc, running } from './code-events.js';

async function queueRun(c, projectId, input, retryOf = null) {
  const prompt = field(input.prompt, 4000);
  const limit = input.max_iterations ?? 3;
  if (!Number.isInteger(limit) || limit < 1 || limit > 5) fail(422, 'validation_error');
  const model = await resolveModel(c, input.model_config_id);
  const agent = ['agent_tools', 'code'].every(cap => model.capabilities.includes(cap));
  const run = c.store.atomic(() => {
    c.store.get('project', projectId);
    if (c.store.list('agent_run',projectId,50).some(running)) fail(409,'generation_in_progress');
    const task = c.store.put('agent_run', {
      id: uuid(), project_id: projectId, prompt, model_config_id: model.id, retry_of: retryOf,
      status: 'queued', activity: 'thinking', mode: agent ? 'agent' : 'chat',
      summary: loc(c, 'Dalam antrean.', 'Queued.'), steps: [], logs: [], files: [],
      iterations: 0, max_iterations: limit, changeset_id: null, requires_approval: false,
      correlation_id: retryOf ? input.correlation_id || retryOf : uuid(),
      error: null, duration_ms: null, started_at: null, finished_at: null, last_event_seq: 0,
    }, projectId);
    emit(c, task, 'status');
    return task;
  });
  return c.enqueue('run', run);
}

function changeSet(c, id, action, input) {
  if (c.method !== 'POST' || !['apply', 'reject', 'undo'].includes(action)) fail(404, 'not_found');
  const { store } = c;
  return store.atomic(() => {
    const set = resolveChanges(store, store.get('changeset', id), action, input.approve_destructive, input.change_id);
    if (set.agent_run_id) {
      const run = store.get('agent_run', set.agent_run_id);
      const summary = {
        apply: loc(c, 'Perubahan diterapkan.', 'Changes applied.'),
        reject: loc(c, 'Perubahan ditolak.', 'Changes rejected.'),
        undo: loc(c, 'Perubahan dibatalkan.', 'Changes reverted.'),
      }[action];
      finish(c, run, 'completed', action==='undo' && set.status==='applied'
        ? loc(c,'Satu perubahan dibatalkan.','One change reverted.') : summary, { [set.status]: true });
    }
    return json(set);
  });
}

function agentRun(c, id, action) {
  const { method, store } = c;
  const run = store.get('agent_run', id);
  if (!action && method === 'GET') return json(run);
  if (action === 'events' && method === 'GET') return events(c, id);
  if (action === 'retry' && method === 'POST') {
    if (!['failed', 'cancelled'].includes(run.status)) fail(409, 'run_not_retryable');
    return queueRun(c, run.project_id, run, run.id);
  }
  if (action === 'cancel' && method === 'POST') {
    if (!running(run) && run.status !== 'waiting_approval') fail(409, 'run_not_cancellable');
    store.atomic(() => {
      if (run.changeset_id) resolveChanges(store, store.get('changeset', run.changeset_id), 'reject');
      finish(c, run, 'cancelled', loc(c, 'Tugas dihentikan.', 'Task stopped.'), { error: 'cancelled' });
      store.del('queue', id);
    });
    c.active.get(id)?.ctrl.abort();
    return json(run);
  }
  fail(404, 'not_found');
}

export function code(c, path, input) {
  const { store, method } = c;
  const [group, id, action, child] = path;
  if (group==='templates' && path.length===1 && method==='GET') return json(templateList);
  if (path.length > 4 || path.some(part => !part)) fail(404, 'not_found');
  if (group === 'runtime' && !id && method === 'GET') return json({ enabled: false, languages: [], image: null });
  if (group === 'changesets' && id && !child) return changeSet(c, id, action, input);
  if (group === 'agent' && id === 'runs' && action) return agentRun(c, action, child);
  if (group !== 'projects') fail(404, 'not_found');
  if (!id) {
    if (method === 'GET') return json(store.list('project'));
    if (method === 'POST') return createProject(store, input);
    fail(404, 'not_found');
  }
  const project = store.get('project', id);
  if (!action && method === 'GET') return json(project);
  if (!action && method === 'DELETE') return deleteProject(c, project);
  if (action === 'files') return editFiles(c, project, child, input);
  if (action === 'agent' && child === 'runs') {
    if (method === 'GET') return json(store.list('agent_run', id, 50));
    if (method === 'POST') return queueRun(c, id, input);
  }
  if (child) fail(404, 'not_found');
  if (action === 'changesets' && method === 'GET') return json(store.list('changeset', id, 50));
  if (method === 'POST') {
    if (action === 'assist') return assist(c, project, input);
    if (action === 'export') return exportProject(c, project);
    if (action === 'run') fail(400, 'code_runtime_disabled');
  }
  fail(404, 'not_found');
}
