import { useCallback, useEffect, useRef, useState } from 'react';

import { useI18n } from '@/i18n';
import { codeApi, type SSEEvent } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { useActivity } from '@/store/activity';
import { useToast } from '@/store/toast';
import type {
  ActivityStage,
  AIConfig,
  CodeAgentEvent,
  CodeAgentRun,
  CodeAgentStep,
  CodeChangeSet,
} from '@/types/api';

export interface LiveCodeStream {
  runId: string;
  path: string;
  action: 'create' | 'update' | 'delete';
  content: string;
}

const KNOWN_STAGES: ActivityStage[] = [
  'thinking',
  'working',
  'writing',
  'generating',
  'generating_image',
  'planning',
  'reviewing',
  'reading_files',
  'analyzing_code',
  'creating_files',
  'editing_code',
  'searching',
  'installing_dependencies',
  'building',
  'testing',
  'debugging',
  'updating_preview',
  'reading',
  'processing',
];

function toStage(activity: string | null | undefined, fallback: ActivityStage = 'working'): ActivityStage {
  if (activity && (KNOWN_STAGES as string[]).includes(activity)) return activity as ActivityStage;
  return fallback;
}

function upsertStep(steps: CodeAgentStep[], step: CodeAgentStep): CodeAgentStep[] {
  const index = steps.findIndex((s) => s.id === step.id);
  if (index === -1) return [...steps, step];
  const next = [...steps];
  next[index] = step;
  return next;
}

function isActiveStatus(status: string | null | undefined): boolean {
  return status === 'queued' || status === 'running';
}

export function useCodeAgent({
  projectId,
  selectedConfig,
  flushSave,
  refreshChangesets,
  onNeedModel,
}: {
  projectId: string;
  selectedConfig: AIConfig | null;
  flushSave: () => Promise<boolean>;
  refreshChangesets: () => Promise<CodeChangeSet[] | null>;
  onNeedModel?: () => void;
}) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const { startTask, updateTask, finishTask, removeTask } = useActivity();

  const [runs, setRuns] = useState<CodeAgentRun[]>([]);
  const [maxIterations, setMaxIterations] = useState(3);
  const [liveStream, setLiveStream] = useState<LiveCodeStream | null>(null);
  const [workingFiles, setWorkingFiles] = useState<string[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const startingRef = useRef(false);
  const retryingRef = useRef(false);

  const runsRef = useRef<CodeAgentRun[]>([]);
  runsRef.current = runs;
  const selectedConfigRef = useRef(selectedConfig);
  selectedConfigRef.current = selectedConfig;
  const flushSaveRef = useRef(flushSave);
  flushSaveRef.current = flushSave;
  const refreshChangesetsRef = useRef(refreshChangesets);
  refreshChangesetsRef.current = refreshChangesets;
  const onNeedModelRef = useRef(onNeedModel);
  onNeedModelRef.current = onNeedModel;
  const cancelRunRef = useRef<(runId?: string) => Promise<void>>(async () => undefined);
  const stoppingRef = useRef(false);
  stoppingRef.current = stopping;
  const streamAbortRef = useRef<AbortController | null>(null);
  const streamRunRef = useRef<string | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const followRunRef = useRef<((run: CodeAgentRun, afterSeq: number, resetStream: boolean) => Promise<void>) | null>(null);
  const mountedRef = useRef(true);

  const latestRun = runs[0] || null;
  const active = isActiveStatus(latestRun?.status);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      streamAbortRef.current?.abort();
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      // The workspace owns rich Code activity; when it unmounts, remove its mirror task so the
      // global Agent Activity sheet never shows a stale running task the user can't follow.
      const runId = streamRunRef.current;
      if (runId) {
        removeTask(`code-run-${runId}`);
        streamRunRef.current = null;
      }
    };
  }, [removeTask]);

  useEffect(() => {
    if (!latestRun || !isActiveStatus(latestRun.status)) return;
    setNowTick(Date.now());
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [latestRun?.id, latestRun?.status]);

  const elapsedMs = (() => {
    if (!latestRun) return 0;
    if (isActiveStatus(latestRun.status)) {
      const base = new Date(latestRun.started_at || latestRun.created_at).getTime();
      return Number.isFinite(base) ? Math.max(0, nowTick - base) : 0;
    }
    return latestRun.duration_ms ?? 0;
  })();

  const upsertRun = useCallback((run: CodeAgentRun) => {
    setRuns((prev) => {
      const index = prev.findIndex((r) => r.id === run.id);
      if (index === -1) return [run, ...prev].slice(0, 20);
      // Keep the list ordered by creation: newest first, but preserve position of updates.
      const next = [...prev];
      if (prev[index].last_event_seq > run.last_event_seq) return prev;
      next[index] = run;
      return next;
    });
  }, []);

  const finishMirror = useCallback(
    (runId: string, status: 'done' | 'failed' | 'stopped', errorCode?: string | null) => {
      finishTask(`code-run-${runId}`, status, errorCode ?? null);
    },
    [finishTask],
  );

  const refreshRun = useCallback(
    async (runId: string): Promise<CodeAgentRun | null> => {
      try {
        const fresh = await codeApi.getAgentRun(runId);
        upsertRun(fresh);
        return fresh;
      } catch (err) {
        if (mountedRef.current) setPanelError(describeError(err,t,'code.agent.connectionLost'));
        return null;
      }
    },
    [upsertRun,t],
  );

  const followRun = useCallback(
    async (initialRun: CodeAgentRun, afterSeq: number, resetStream: boolean) => {
      const runId = initialRun.id;
      streamAbortRef.current?.abort();
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      const controller = new AbortController();
      streamAbortRef.current = controller;
      streamRunRef.current = runId;
      if (resetStream) {
        reconnectAttemptsRef.current = 0;
        setLiveStream(null);
        setWorkingFiles([]);
      }
      startTask({
        id: `code-run-${runId}`,
        kind: 'code',
        title: initialRun.prompt.slice(0, 56) || initialRun.mode,
        stage: toStage(initialRun.activity, initialRun.status === 'queued' ? 'thinking' : 'working'),
        stoppable: true,
        stop: () => {
          void cancelRunRef.current(runId);
        },
      });

      let cursor = afterSeq;
      const handleEvent = (evt: SSEEvent) => {
        if (evt.event !== 'activity') return;
        const d = evt.data as CodeAgentEvent;
        if (!d || d.run_id !== runId || controller.signal.aborted || d.seq <= cursor) return;
        cursor = d.seq;
        if (d.kind === 'status') {
          const status = d.status;
          setRuns((prev) =>
            prev.map((r) => {
              if (r.id !== runId) return r;
              const terminal = status === 'completed' || status === 'failed' || status === 'cancelled';
              return {
                ...r,
                status: status || r.status,
                iterations: d.iterations ?? r.iterations,
                mode: d.mode ?? r.mode,
                activity: d.activity ?? r.activity,
                summary: d.summary || r.summary,
                last_event_seq: d.seq,
                updated_at: d.timestamp,
                changeset_id: (d.data?.changeset_id as string | undefined) || r.changeset_id,
                requires_approval:
                  d.data?.requires_approval !== undefined ? !!d.data.requires_approval : r.requires_approval,
                error: status === 'completed' || status === 'waiting_approval' ? null : ((d.data?.error as string | undefined) ?? r.error),
                finished_at: terminal ? d.timestamp : r.finished_at,
              };
            }),
          );
          if (status && ['waiting_approval', 'completed', 'failed', 'cancelled'].includes(status)) {
            finishMirror(
              runId,
              status === 'failed' ? 'failed' : status === 'cancelled' ? 'stopped' : 'done',
              (d.data?.error as string | undefined) ?? null,
            );
            setWorkingFiles([]);
            setLiveStream(null);
            if (d.files?.length) {
              setWorkingFiles([]);
            }
          } else if (status === 'running') {
            updateTask(`code-run-${runId}`, {
              stage: toStage(d.activity, 'working'),
              detail: d.summary ? { label: d.summary } : null,
            });
          }
          return;
        }
        if (d.kind === 'step') {
          const step = d.data?.step;
          if (!step) return;
          setRuns((prev) =>
            prev.map((r) =>
              r.id === runId ? { ...r, steps: upsertStep(r.steps, step), last_event_seq: d.seq } : r,
            ),
          );
          if (step.status === 'running' && step.files?.length) {
            setWorkingFiles((prev) => Array.from(new Set([...prev, ...step.files])).slice(-12));
          }
          return;
        }
        if (d.kind === 'log') {
          const log = d.data?.log;
          if (!log) return;
          setRuns((prev) =>
            prev.map((r) =>
              r.id === runId
                ? { ...r, logs: [...(r.logs || []), log].slice(-240), last_event_seq: d.seq }
                : r,
            ),
          );
          return;
        }
        if (d.kind === 'delta') {
          const path = d.data?.path;
          const delta = d.data?.delta;
          if (!path || typeof delta !== 'string') return;
          const action = (d.data?.action as 'create' | 'update' | 'delete') || 'update';
          setLiveStream((prev) =>
            prev && prev.runId === runId && prev.path === path && !d.data.reset
              ? { ...prev, content: prev.content + delta }
              : { runId, path, action, content: delta },
          );
          setWorkingFiles((prev) => (prev.includes(path) ? prev : [...prev, path].slice(-12)));
          setRuns((prev) =>
            prev.map((r) => (r.id === runId ? { ...r, last_event_seq: d.seq } : r)),
          );
        }
      };

      try {
        await codeApi.streamAgentRun(runId, { afterSeq, signal: controller.signal, onEvent: handleEvent });
      } catch (err) {
        if (!controller.signal.aborted && mountedRef.current) {
          setPanelError(describeError(err, t, 'code.workspace.assistantError'));
        }
      } finally {
        if (streamAbortRef.current === controller) {
          streamAbortRef.current = null;
          streamRunRef.current = null;
        }
        if (!controller.signal.aborted) {
          const fresh = await refreshRun(runId);
          await refreshChangesetsRef.current();
          if (fresh && !isActiveStatus(fresh.status)) {
            reconnectAttemptsRef.current = 0;
            setLiveStream(null);
            setWorkingFiles([]);
            if (fresh.status === 'waiting_approval') finishMirror(runId, 'done');
            else if (fresh.status === 'failed') finishMirror(runId, 'failed', fresh.error);
            else if (fresh.status === 'cancelled') finishMirror(runId, 'stopped');
          } else if (mountedRef.current) {
            // Network drop while the backend is still working: resume from the last persisted event.
            if (reconnectAttemptsRef.current < 5) {
              reconnectAttemptsRef.current += 1;
              reconnectTimerRef.current = setTimeout(() => {
                reconnectTimerRef.current = null;
                if (!mountedRef.current) return;
                if (streamRunRef.current !== null) return;
                const current = runsRef.current.find((r) => r.id === runId);
                if (!current || !isActiveStatus(current.status)) return;
                void followRunRef.current?.(current, Math.max(cursor,current.last_event_seq || 0), false);
              }, 1200 * reconnectAttemptsRef.current);
            } else {
              setPanelError(t('code.agent.connectionLost'));
              finishMirror(runId, 'failed', 'stream_disconnected');
            }
          }
        } else if (mountedRef.current) {
          // Aborted because the workspace started a different run / retried; clear stale mirror if still ours.
          const activeRunId = streamRunRef.current;
          if (activeRunId && activeRunId !== runId) {
            finishMirror(runId, 'stopped');
          }
        }
      }
    },
    [finishMirror, refreshRun, startTask, t, updateTask],
  );
  followRunRef.current = followRun;

  const cancelRun = useCallback(
    async (runId?: string) => {
      const targetId = runId || runsRef.current[0]?.id;
      if (!targetId || stoppingRef.current) return;
      setStopping(true);
      try {
        const updated = await codeApi.cancelAgentRun(targetId);
        upsertRun(updated);
        finishMirror(targetId, updated.status === 'cancelled' ? 'stopped' : 'done', updated.error);
        setLiveStream(null);
        setWorkingFiles([]);
        await refreshChangesetsRef.current();
      } catch (err) {
        showToast(describeError(err, t), 'danger');
        await refreshRun(targetId);
      } finally {
        if (mountedRef.current) setStopping(false);
      }
    },
    [finishMirror, refreshRun, showToast, t, upsertRun],
  );
  cancelRunRef.current = cancelRun;

  const startRun = useCallback(
    async (promptText: string): Promise<boolean> => {
      if (startingRef.current) return false;
      if (isActiveStatus(runsRef.current[0]?.status)) return false;
      const cfg = selectedConfigRef.current;
      const clean = promptText.trim();
      if (!cfg) {
        setPanelError(t('code.workspace.modelRequired'));
        onNeedModelRef.current?.();
        return false;
      }
      if (!clean) {
        setPanelError(t('code.workspace.promptRequired'));
        return false;
      }
      startingRef.current = true;
      setStarting(true);
      setPanelError(null);
      try {
        const ok = await flushSaveRef.current();
        if (!ok) return false;
        const created = await codeApi.createAgentRun(projectId, { prompt: clean, model_config_id: cfg.id, max_iterations:maxIterations });
        if (!mountedRef.current) return true;
        upsertRun(created);
        setLiveStream(null);
        setWorkingFiles([]);
        setSheetOpen(true);
        void followRun(created, 0, true);
        return true;
      } catch (err) {
        if (mountedRef.current) setPanelError(describeError(err, t, 'code.workspace.assistantError'));
        return false;
      } finally {
        startingRef.current = false;
        if (mountedRef.current) setStarting(false);
      }
    },
    [followRun, projectId, t, upsertRun,maxIterations],
  );

  const retryRun = useCallback(
    async (runId: string): Promise<boolean> => {
      if (retryingRef.current) return false;
      retryingRef.current = true;
      setRetrying(true);
      setPanelError(null);
      try {
        if (!await flushSaveRef.current()) return false;
        const next = await codeApi.retryAgentRun(runId);
        if (!mountedRef.current) return true;
        upsertRun(next);
        setLiveStream(null);
        setWorkingFiles([]);
        setSheetOpen(true);
        void followRun(next, 0, true);
        return true;
      } catch (err) {
        const message = describeError(err, t, 'code.workspace.assistantError');
        if (mountedRef.current) setPanelError(message);
        showToast(message, 'danger');
        return false;
      } finally {
        retryingRef.current = false;
        if (mountedRef.current) setRetrying(false);
      }
    },
    [followRun, showToast, t, upsertRun],
  );

  const adoptRuns = useCallback(
    (list: CodeAgentRun[]) => {
      const ordered = [...list].sort((a,b)=>Number(isActiveStatus(b.status))-Number(isActiveStatus(a.status)) ||
        Date.parse(b.created_at)-Date.parse(a.created_at));
      setRuns(ordered);
      const first = ordered[0];
      if (first && isActiveStatus(first.status)) {
        void followRun(first, first.last_event_seq || 0, true);
      }
    },
    [followRun],
  );

  const clearStream = useCallback(() => {
    setLiveStream(null);
    setWorkingFiles([]);
  }, []);

  return {
    maxIterations,
    setMaxIterations,
    runs,
    latestRun,
    liveStream,
    workingFiles,
    active,
    sheetOpen,
    setSheetOpen,
    starting,
    stopping,
    retrying,
    panelError,
    setPanelError,
    elapsedMs,
    startRun,
    cancelRun,
    retryRun,
    followRun,
    adoptRuns,
    refreshRun,
    upsertRun,
    clearStream,
  };
}
