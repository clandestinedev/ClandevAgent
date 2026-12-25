import { dropDocApi } from '@/lib/api';
import type { useActivity } from '@/store/activity';
import type { ActivityDetail, ActivityStage, DropDocJob } from '@/types/api';

type ActivityApi = ReturnType<typeof useActivity>;

export function dropDocTaskId(jobId: string): string {
  return `dropdoc-${jobId}`;
}

export function isDropDocActive(status: DropDocJob['status']): boolean {
  return status === 'queued' || status === 'reading' || status === 'mapping';
}

export function dropDocStage(job: DropDocJob): {
  stage: ActivityStage;
  detail: ActivityDetail | null;
  progress: number;
  terminal: 'done' | 'failed' | 'stopped' | null;
} {
  switch (job.status) {
    case 'queued':
      return { stage: 'processing', detail: null, progress: 0, terminal: null };
    case 'reading':
      return { stage: 'reading', detail: null, progress: job.progress, terminal: null };
    case 'mapping':
      return { stage: 'processing', detail: null, progress: job.progress, terminal: null };
    case 'ready':
      return { stage: 'processing', detail: null, progress: 100, terminal: 'done' };
    case 'failed':
      return { stage: 'processing', detail: null, progress: job.progress, terminal: 'failed' };
    case 'cancelled':
      return { stage: 'processing', detail: null, progress: job.progress, terminal: 'stopped' };
  }
}

/** Mirrors real Drop Doc backend state into the global Agent Activity store. */
export function syncDropDocActivity(activity: ActivityApi, job: DropDocJob): void {
  const taskId = dropDocTaskId(job.id);
  const info = dropDocStage(job);
  if (info.terminal) {
    if (activity.hasTask(taskId)) {
      activity.finishTask(taskId, info.terminal, job.error ?? null);
    }
    return;
  }
  const title = `${job.source_file.original_name} → ${job.template_name}`;
  activity.startTask({
    id: taskId,
    kind: 'dropdoc',
    title,
    stage: info.stage,
    detail: info.detail,
    progress: info.progress,
    stoppable: true,
    stop: async () => {
      try {
        await dropDocApi.cancelJob(job.id);
        activity.finishTask(taskId, 'stopped');
      } catch {
        // If the task finished before the cancel arrived, polling will reconcile the final state.
      }
    },
  });
}
