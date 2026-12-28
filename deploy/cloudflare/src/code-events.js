import { now, stream, uuid } from './common.js';

export const running = run => ['queued', 'running'].includes(run.status);
export const loc = (c, id, en) => c.user.locale === 'id' ? id : en;
const eventId = (run, seq) => run + ':' + String(seq).padStart(10, '0');

export function emit(c, run, kind, data = {}, files = []) {
  const seq = ++run.last_event_seq;
  c.store.put('event', {
    id: eventId(run.id, seq), run_id: run.id, task_id: run.id, seq, kind, type: kind, timestamp: now(),
    status: run.status, activity: run.activity, iterations: run.iterations, mode: run.mode,
    correlation_id: run.correlation_id, stage_status: data.step?.status ?? null,
    summary: data.log?.message ?? data.step?.summary ?? run.summary, files, data,
  }, run.id);
  c.store.put('agent_run', run, run.project_id);
  c.events.dispatchEvent(new Event(run.id));
}

export function log(c, run, message, level = 'info', files = [], details = {}) {
  const entry = { ts: now(), level, scope: run.activity, message, files, ...details };
  run.logs.push(entry);
  if (run.logs.length > 240) run.logs.shift();
  emit(c, run, 'log', { log: entry }, files);
}

export function startStep(c, run, activity, title, files = [], approval = false) {
  run.activity = activity;
  run.summary = title;
  const step = {
    id: uuid(), title, activity, status: approval ? 'pending' : 'running', files,
    summary: title, requires_approval: approval, started_at: now(), finished_at: null,
  };
  run.steps.push(step);
  emit(c, run, 'status', {}, files);
  emit(c, run, 'step', { step }, files);
  return step;
}

export function endStep(c, run, step, status = 'completed', summary = step.title) {
  Object.assign(step, { status, summary, finished_at: now(), duration_ms: Date.now()-Date.parse(step.started_at) });
  emit(c, run, 'step', { step }, step.files);
}

export function finish(c, run, status, summary, data = {}) {
  if (status === 'failed' || status === 'cancelled') {
    log(c, run, summary, status === 'failed' ? 'error' : 'warning', [], {code:data.error});
  }
  for (const step of run.steps) {
    if (step.status === 'running') endStep(c, run, step, status === 'failed' ? 'failed' : 'skipped', summary);
    if (step.status === 'pending' && status !== 'waiting_approval') {
      endStep(c, run, step, data.applied ? 'completed' : 'skipped', summary);
    }
  }
  run.status = status;
  run.summary = summary;
  run.error = data.error ?? null;
  run.finished_at = status === 'waiting_approval' ? null : now();
  run.duration_ms ??= run.started_at ? Math.max(0, Date.now() - Date.parse(run.started_at)) : 0;
  emit(c, run, 'status', { ...data, changeset_id: run.changeset_id, requires_approval: run.requires_approval },
    run.files.map(file => file.path));
}

function waitForEvent(target, id) {
  return new Promise(resolve => {
    const timer = setTimeout(done, 15000);
    function done() {
      clearTimeout(timer);
      target.removeEventListener(id, done);
      resolve();
    }
    target.addEventListener(id, done);
  });
}

export function events(c, id) {
  let after = Number(c.url.searchParams.get('after_seq'));
  if (!Number.isSafeInteger(after) || after < 0) after = 0;
  return stream(async send => {
    while (true) {
      const run = c.store.get('agent_run', id, false);
      if (!run) return;
      if (after < run.last_event_seq) {
        const rows = c.store.sql.exec(
          "SELECT data FROM records WHERE kind='event' AND id>? AND id<=? ORDER BY id LIMIT 64",
          eventId(id, after), eventId(id, run.last_event_seq)
        ).toArray();
        if (!rows.length) return;
        for (const row of rows) {
          const event = JSON.parse(row.data);
          await send('activity', event);
          after = event.seq;
        }
      } else if (running(run)) await waitForEvent(c.events, id);
      else {
        await send('end', { run_id: id, task_id: id, status: run.status, last_seq: run.last_event_seq, timestamp: now() });
        return;
      }
    }
  });
}
