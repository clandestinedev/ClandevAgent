import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

import type { ActivityDetail, ActivityStage } from '@/types/api';

export type TaskKind = 'chat' | 'dropdoc' | 'code' | 'upload';
export type TaskStatus = 'active' | 'done' | 'failed' | 'stopped';

export interface ActivityTask {
  id: string;
  kind: TaskKind;
  title: string;
  stage: ActivityStage;
  detail?: ActivityDetail | null;
  /** 0–100, only when the backend reports a real measurable progress. */
  progress?: number | null;
  status: TaskStatus;
  createdAt: number;
  finishedAt?: number | null;
  errorCode?: string | null;
  /** True only when a real cancel/abort handler exists for this task. */
  stoppable?: boolean;
}

export interface StartTaskInput {
  id: string;
  kind: TaskKind;
  title: string;
  stage?: ActivityStage;
  detail?: ActivityDetail | null;
  progress?: number | null;
  stoppable?: boolean;
  stop?: () => void | Promise<void>;
}

interface ActivityContextValue {
  tasks: ActivityTask[];
  activeTasks: ActivityTask[];
  recentTasks: ActivityTask[];
  sheetOpen: boolean;
  openActivity: () => void;
  closeActivity: () => void;
  startTask: (input: StartTaskInput) => void;
  updateTask: (
    id: string,
    patch: Partial<Pick<ActivityTask, 'title' | 'stage' | 'detail' | 'progress' | 'errorCode'>>,
  ) => void;
  finishTask: (id: string, status?: Exclude<TaskStatus, 'active'>, errorCode?: string | null) => void;
  removeTask: (id: string) => void;
  stopTask: (id: string) => void;
  hasTask: (id: string) => boolean;
  clearRecent: () => void;
}

const ActivityContext = createContext<ActivityContextValue | null>(null);

export function ActivityProvider({ children }: { children: React.ReactNode }) {
  const [tasks, setTasks] = useState<ActivityTask[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const stopHandlers = useRef<Map<string, () => void | Promise<void>>>(new Map());
  const tasksRef = useRef<ActivityTask[]>([]);
  tasksRef.current = tasks;

  const startTask = useCallback((input: StartTaskInput) => {
    if (input.stop) stopHandlers.current.set(input.id, input.stop);
    else stopHandlers.current.delete(input.id);
    setTasks((prev) => {
      const existing = prev.find((t) => t.id === input.id);
      if (existing) {
        return prev.map((t) =>
          t.id === input.id
            ? {
                ...t,
                kind: input.kind,
                title: input.title,
                stage: input.stage ?? t.stage,
                detail: input.detail ?? t.detail,
                progress: input.progress !== undefined ? input.progress : t.progress,
                status: 'active',
                errorCode: null,
                finishedAt: null,
                stoppable: input.stoppable ?? !!input.stop,
              }
            : t,
        );
      }
      const task: ActivityTask = {
        id: input.id,
        kind: input.kind,
        title: input.title,
        stage: input.stage ?? 'thinking',
        detail: input.detail ?? null,
        progress: input.progress ?? null,
        status: 'active',
        createdAt: Date.now(),
        finishedAt: null,
        errorCode: null,
        stoppable: input.stoppable ?? !!input.stop,
      };
      return [task, ...prev].slice(0, 30);
    });
  }, []);

  const updateTask = useCallback<ActivityContextValue['updateTask']>((id, patch) => {
    setTasks((prev) =>
      prev.map((t) =>
        t.id === id && t.status === 'active'
          ? {
              ...t,
              ...('title' in patch && patch.title !== undefined ? { title: patch.title } : {}),
              ...('stage' in patch && patch.stage !== undefined ? { stage: patch.stage } : {}),
              ...('detail' in patch ? { detail: patch.detail ?? null } : {}),
              ...('progress' in patch ? { progress: patch.progress ?? null } : {}),
              ...('errorCode' in patch ? { errorCode: patch.errorCode ?? null } : {}),
            }
          : t,
      ),
    );
  }, []);

  const finishTask = useCallback<ActivityContextValue['finishTask']>((id, status = 'done', errorCode = null) => {
    stopHandlers.current.delete(id);
    setTasks((prev) =>
      prev.map((t) =>
        t.id === id && t.status === 'active'
          ? { ...t, status, finishedAt: Date.now(), errorCode, progress: status === 'done' ? 100 : t.progress }
          : t,
      ),
    );
  }, []);

  const removeTask = useCallback((id: string) => {
    stopHandlers.current.delete(id);
    setTasks((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const stopTask = useCallback((id: string) => {
    const current = tasksRef.current.find((t) => t.id === id);
    if (!current || current.status !== 'active') return;
    const handler = stopHandlers.current.get(id);
    if (handler) {
      void Promise.resolve(handler()).catch(() => undefined);
    }
  }, []);

  const hasTask = useCallback((id: string) => tasks.some((t) => t.id === id), [tasks]);

  const clearRecent = useCallback(() => {
    setTasks((prev) => prev.filter((t) => t.status === 'active'));
  }, []);

  const value = useMemo<ActivityContextValue>(() => {
    const activeTasks = tasks.filter((t) => t.status === 'active');
    const recentTasks = tasks
      .filter((t) => t.status !== 'active')
      .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
      .slice(0, 8);
    return {
      tasks,
      activeTasks,
      recentTasks,
      sheetOpen,
      openActivity: () => setSheetOpen(true),
      closeActivity: () => setSheetOpen(false),
      startTask,
      updateTask,
      finishTask,
      removeTask,
      stopTask,
      hasTask,
      clearRecent,
    };
  }, [tasks, sheetOpen, startTask, updateTask, finishTask, removeTask, stopTask, hasTask, clearRecent]);

  return <ActivityContext.Provider value={value}>{children}</ActivityContext.Provider>;
}

export function useActivity(): ActivityContextValue {
  const ctx = useContext(ActivityContext);
  if (!ctx) throw new Error('useActivity must be used inside ActivityProvider');
  return ctx;
}
