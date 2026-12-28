import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { shareSource } from '@/lib/files';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import CodeEditor from '@/components/code/CodeEditor';
import { CodeActivityBar } from '@/components/code/CodeActivityBar';
import { CodeActivitySheet } from '@/components/code/CodeActivitySheet';
import { CodeFilesTab } from '@/components/code/CodeFilesTab';
import { CodePreviewTab } from '@/components/code/CodePreviewTab';
import {
  ChangeStats,
  DiffReviewSheet,
  changeActionLabel,
  statusBadge,
  type DiffBusyAction,
} from '@/components/code/DiffReviewSheet';
import { ModelPickerSheet } from '@/components/sheets/ModelPickerSheet';
import { ActivityButton } from '@/components/ui/ActivityButton';
import { AppText } from '@/components/ui/AppText';
import { AssistantAvatar } from '@/components/ui/Avatar';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { Badge } from '@/components/ui/Card';
import { Button, IconButton } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { Shimmer, Skeleton } from '@/components/ui/Shimmer';
import { useCodeAgent, type LiveCodeStream } from '@/hooks/useCodeAgent';
import { useModelConfigs } from '@/hooks/useModelConfigs';
import { useI18n } from '@/i18n';
import { ApiError, codeApi } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { downloadOrShare } from '@/lib/files';
import { formatClock, formatRelative } from '@/lib/format';
import { useAuth } from '@/store/auth';
import { useToast } from '@/store/toast';
import { colors, fonts, radii } from '@/theme';
import type {
  AIConfig,
  CodeAgentRun,
  CodeChangeSet,
  CodeProject,
  ProjectFile,
  RuntimeConfig,
  RuntimeResult,
} from '@/types/api';

type SaveState = 'idle' | 'saving' | 'saved' | 'error';
type WorkspaceTab = 'chat' | 'editor' | 'files' | 'preview';

function fileIcon(path: string): keyof typeof Ionicons.glyphMap {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  if (ext === 'html' || ext === 'htm') return 'globe-outline';
  if (ext === 'css') return 'color-palette-outline';
  if (ext === 'md' || ext === 'txt') return 'document-text-outline';
  if (ext === 'json') return 'document-text-outline';
  if (ext === 'py') return 'terminal-outline';
  return 'code-slash-outline';
}

function baseName(path: string): string {
  return path.split('/').pop() || path;
}

function sortFiles(list: ProjectFile[]): ProjectFile[] {
  return [...list].sort((a, b) => {
    if (a.path === 'index.html') return -1;
    if (b.path === 'index.html') return 1;
    return a.path.localeCompare(b.path);
  });
}

export default function CodeWorkspaceScreen() {
  const params = useLocalSearchParams<{ id: string; brief?:string }>();
  const projectId = String(params.id || '');
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { height: windowHeight, width } = useWindowDimensions();
  const { t } = useI18n();
  const { user } = useAuth();
  const { showToast } = useToast();
  const models = useModelConfigs();
  const aiName = (user?.ai_nickname || '').trim() || 'Clandev';
  const {
    load: loadModels,
    configs: modelConfigs,
    selectedConfig,
    selectedId,
    select: selectModel,
    loading: modelsLoading,
    error: modelsError,
  } = models;

  const [project, setProject] = useState<CodeProject | null>(null);
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [changesets, setChangesets] = useState<CodeChangeSet[]>([]);
  const [runtime, setRuntime] = useState<RuntimeConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<WorkspaceTab>('chat');
  const [editorFilesOpen, setEditorFilesOpen] = useState(false);

  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [exporting, setExporting] = useState(false);
  const [running, setRunning] = useState(false);
  const [prompt, setPrompt] = useState('');

  const [pickerOpen, setPickerOpen] = useState(false);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [moving, setMoving] = useState<ProjectFile | null>(null);
  const versions = useRef(new Map<string,string>());
  const saving = useRef<Promise<boolean> | null>(null);
  const [newFilePath, setNewFilePath] = useState('');
  const [newFileError, setNewFileError] = useState<string | null>(null);
  const [creatingFile, setCreatingFile] = useState(false);
  const [fileToDelete, setFileToDelete] = useState<ProjectFile | null>(null);
  const [deletingFile, setDeletingFile] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewChangeset, setReviewChangeset] = useState<CodeChangeSet | null>(null);
  const [busyAction, setBusyAction] = useState<DiffBusyAction>(null);
  const busyActionRef = useRef<DiffBusyAction>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRun, setHistoryRun] = useState<string | null>(null);
  const [approvalTarget, setApprovalTarget] = useState<CodeChangeSet | null>(null);
  const [previewKey, setPreviewKey] = useState(1);
  const [runtimeOutput, setRuntimeOutput] = useState<RuntimeResult | null>(null);
  const [runtimeEntry, setRuntimeEntry] = useState<string | null>(null);
  const [runtimeSheetOpen, setRuntimeSheetOpen] = useState(false);

  const mountedRef = useRef(true);
  const selectedIdRef = useRef<string | null>(null);
  const draftRef = useRef('');
  const pendingSaveRef = useRef<{ fileId: string; content: string } | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushSaveRef = useRef<() => Promise<boolean>>(async () => true);
  selectedIdRef.current = selectedFileId;
  draftRef.current = draft;

  const selectedFile = files.find((f) => f.id === selectedFileId) || null;

  const chooseFile = useCallback((list: ProjectFile[], preferredId?: string | null, preferredPath?: string | null) => {
    versions.current = new Map(list.map(f => [f.id, f.revision || f.updated_at]));
    const target =
      (preferredPath && list.find((f) => f.path === preferredPath)) ||
      (preferredId && list.find((f) => f.id === preferredId)) ||
      list.find((f) => f.path === 'index.html') ||
      list[0] ||
      null;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingSaveRef.current = null;
    const id = target?.id ?? null;
    const content = target?.content ?? '';
    selectedIdRef.current = id;
    draftRef.current = content;
    setSelectedFileId(id);
    setDraft(content);
    setDirty(false);
    setSaveState('idle');
  }, []);

  const saveOne = useCallback(async (): Promise<boolean> => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingSaveRef.current;
    if (!pending) return true;
    pendingSaveRef.current = null;
    if (mountedRef.current) setSaveState('saving');
    try {
      const updated = await codeApi.updateFile(projectId, pending.fileId, pending.content, versions.current.get(pending.fileId));
      versions.current.set(updated.id, updated.revision || updated.updated_at);
      if (mountedRef.current) {
        setFiles(prev => prev.map(f => f.id === updated.id
          ? {...updated, content:f.content === pending.content ? updated.content : f.content} : f));
        if (selectedIdRef.current === pending.fileId) {
          if (draftRef.current === updated.content) {
            setDirty(false);
            setSaveState('saved');
          } else {
            setSaveState('saving');
          }
        }
      }
      return true;
    } catch (err) {
      if (!pendingSaveRef.current) pendingSaveRef.current = pending;
      if (mountedRef.current) {
        setSaveState('error');
        showToast(describeError(err, t, 'code.workspace.saveError'), 'danger');
      }
      return false;
    }
  }, [projectId, showToast, t]);
  const flushSave = useCallback(async (): Promise<boolean> => {
    while (saving.current || pendingSaveRef.current) {
      if (!saving.current) saving.current = saveOne().finally(() => { saving.current = null; });
      if (!await saving.current) return false;
    }
    return true;
  }, [saveOne]);
  flushSaveRef.current = flushSave;

  const refreshChangesets = useCallback(async (): Promise<CodeChangeSet[] | null> => {
    try {
      const list = await codeApi.listChangeSets(projectId);
      if (mountedRef.current) setChangesets(list);
      return list;
    } catch (error) {
      if (mountedRef.current) showToast(describeError(error,t), 'danger');
      return null;
    }
  }, [projectId,showToast,t]);

  const agent = useCodeAgent({
    projectId,
    selectedConfig,
    flushSave,
    refreshChangesets,
    onNeedModel: () => {
      setPickerOpen(true);
      void loadModels(selectedId);
    },
  });
  const {
    runs,
    latestRun,
    liveStream,
    workingFiles,
    active: agentActive,
    sheetOpen,
    setSheetOpen,
    starting: startingRun,
    stopping,
    retrying,
    panelError,
    setPanelError,
    elapsedMs,
    startRun,
    cancelRun,
    retryRun,
    refreshRun,
    adoptRuns,
    clearStream,
  } = agent;

  const activeChangeset = useMemo(() => {
    if (latestRun) {
      return latestRun.changeset_id ? changesets.find((c) => c.id === latestRun.changeset_id) || null : null;
    }
    return changesets[0] || null;
  }, [latestRun, changesets]);
  const panelRun = runs.find(item => item.id === historyRun) || latestRun;
  const panelChanges = historyRun ? changesets.find(item=>item.id===panelRun?.changeset_id) || null : activeChangeset;

  const runExts = runtime?.enabled ? (runtime.languages.includes('python') ? ['py'] : ['js', 'mjs']) : [];
  const canRun =
    runExts.length > 0 && files.some((f) => runExts.includes(f.path.split('.').pop()?.toLowerCase() || ''));
  const agentMode = !!selectedConfig && selectedConfig.capabilities.includes('agent_tools') && selectedConfig.capabilities.includes('code');
  const workingOnSelected = !!selectedFile && agentActive && (workingFiles.includes(selectedFile.path) || liveStream?.path === selectedFile.path);
  const stagedChangeForSelected =
    activeChangeset && activeChangeset.status === 'proposed' && selectedFile
      ? activeChangeset.changes.find((c) => c.path === selectedFile.path)
      : undefined;

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [proj, list, csets, rt, agentRuns] = await Promise.all([
        codeApi.getProject(projectId),
        codeApi.listFiles(projectId),
        codeApi.listChangeSets(projectId),
        codeApi.runtimeConfig().catch(() => ({ enabled: false, languages: [], image: null }) as RuntimeConfig),
        codeApi.listAgentRuns(projectId),
      ]);
      if (!mountedRef.current) return;
      setProject(proj);
      if (params.brief && !agentRuns.length) setPrompt(proj.description);
      const sorted = sortFiles(list);
      setFiles(sorted);
      setChangesets(csets);
      setRuntime(rt);
      chooseFile(sorted);
      adoptRuns(agentRuns);
      await loadModels(null);
      if (mountedRef.current) setTab('chat');
    } catch (err) {
      if (mountedRef.current) setLoadError(describeError(err, t, 'code.loadError'));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, chooseFile]);

  useEffect(() => {
    mountedRef.current = true;
    const subscription=AppState.addEventListener('change',state=>{
      if (state!=='active') void flushSaveRef.current();
    });
    void loadAll();
    return () => {
      mountedRef.current = false;
      subscription.remove();
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      void flushSaveRef.current();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // Keep the newer prompt error cleared when the user types or opens a sheet.
  const clearPanelError = () => {
    if (panelError) setPanelError(null);
  };

  const handleEditorChange = (text: string) => {
    if (!selectedFileId) return;
    draftRef.current = text;
    setDraft(text);
    setDirty(true);
    setSaveState('saving');
    setFiles((prev) => prev.map((f) => (f.id === selectedFileId ? { ...f, content: text } : f)));
    pendingSaveRef.current = { fileId: selectedFileId, content: text };
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void flushSaveRef.current();
    }, 700);
  };

  const selectFile = async (next: ProjectFile): Promise<boolean> => {
    if (next.id === selectedFileId) return true;
    if (!await flushSave()) return false;
    const target = files.find((f) => f.id === next.id) || next;
    selectedIdRef.current = target.id;
    draftRef.current = target.content;
    setSelectedFileId(target.id);
    setDraft(target.content);
    setDirty(false);
    setSaveState('idle');
    return true;
  };

  const reloadFilesReconcile = async (preferredPath?: string | null) => {
    const fresh = sortFiles(await codeApi.listFiles(projectId));
    setFiles(fresh);
    chooseFile(fresh, selectedIdRef.current, preferredPath ?? null);
  };

  const switchTab = (next: WorkspaceTab) => {
    if (next !== 'editor' && pendingSaveRef.current) void flushSave();
    if (next === 'preview') setPreviewKey((k) => k + 1);
    setTab(next);
  };

  const openFileFromTab = async (file: ProjectFile) => {
    const ok = await selectFile(file);
    if (ok) setTab('editor');
  };

  const openAddFile = () => {
    setMoving(null);
    setNewFilePath('');
    setNewFileError(null);
    setNewFileOpen(true);
  };

  // ------------------------- Files -------------------------

  const createFile = async () => {
    const path = newFilePath.trim();
    if (!path) {
      setNewFileError(t('code.workspace.newFilePlaceholder'));
      return;
    }
    if (creatingFile) return;
    setCreatingFile(true);
    setNewFileError(null);
    try {
      if (!await flushSave()) return;
      const created = moving
        ? await codeApi.updateFile(projectId,moving.id,moving.content,versions.current.get(moving.id),path)
        : await codeApi.createFile(projectId, { path });
      if (moving && created.path !== path) throw new Error(t('errors.badRequest'));
      versions.current.set(created.id,created.revision || created.updated_at);
      const next = sortFiles([...files.filter(f=>f.id!==created.id), created]);
      setFiles(next);
      setNewFileOpen(false);
      setNewFilePath('');
      selectedIdRef.current = created.id;
      draftRef.current = created.content;
      setSelectedFileId(created.id);
      setDraft(created.content);
      setDirty(false);
      setSaveState('idle');
      setTab('editor');
      showToast(t(moving ? 'common.saved' : 'code.workspace.fileCreated'), 'success');
    } catch (err) {
      setNewFileError(describeError(err, t));
    } finally {
      setCreatingFile(false);
    }
  };

  const confirmDeleteFile = async () => {
    if (!fileToDelete || deletingFile) return;
    setDeletingFile(true);
    try {
      if (!await flushSave()) return;
      await codeApi.deleteFile(projectId, fileToDelete.id, versions.current.get(fileToDelete.id) || fileToDelete.updated_at);
      const remaining = files.filter((f) => f.id !== fileToDelete.id);
      setFiles(remaining);
      if (fileToDelete.id === selectedIdRef.current) chooseFile(remaining);
      showToast(t('code.workspace.fileDeleted'), 'success');
      setFileToDelete(null);
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    } finally {
      setDeletingFile(false);
    }
  };

  // ------------------------- Export / Preview / Runtime -------------------------

  const handleExport = async () => {
    if (exporting) return;
    const ok = await flushSave();
    if (!ok) return;
    setExporting(true);
    try {
      const file = await codeApi.exportProject(projectId);
      showToast(t('code.workspace.exportSuccess'), 'success');
      await downloadOrShare(file);
    } catch (err) {
      showToast(describeError(err, t, 'code.workspace.exportError'), 'danger');
    } finally {
      setExporting(false);
    }
  };

  const openPreviewTab = () => {
    if (pendingSaveRef.current) void flushSave();
    setPreviewKey((k) => k + 1);
    setTab('preview');
  };

  const openFullscreenPreview = async () => {
    if (!await flushSave()) return;
    router.push(`/code/${projectId}/preview`);
  };

  const runCode = async () => {
    if (running || !runtime?.enabled) return;
    const ok = await flushSave();
    if (!ok) return;
    const exts = runtime.languages.includes('python') ? ['py'] : ['js', 'mjs'];
    const entry =
      selectedFile && exts.includes(selectedFile.path.split('.').pop()?.toLowerCase() || '')
        ? selectedFile
        : files.find((f) => exts.includes(f.path.split('.').pop()?.toLowerCase() || ''));
    if (!entry) {
      showToast(t('code.workspace.runtimeLanguageUnsupported'), 'danger');
      return;
    }
    setRunning(true);
    try {
      const result = await codeApi.runProject(projectId, entry.path);
      setRuntimeOutput(result);
      setRuntimeEntry(entry.path);
      setRuntimeSheetOpen(true);
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    } finally {
      setRunning(false);
    }
  };

  // ------------------------- Code Agent -------------------------

  const sendPrompt = async () => {
    setHistoryRun(null);
    if (startingRun || agentActive) return;
    const text = prompt.trim();
    const ok = await startRun(text);
    if (ok) {
      setPrompt('');
      setTab('chat');
    }
  };

  const stopActiveRun = () => {
    if (!agentActive) return;
    void cancelRun(latestRun?.id);
  };

  const retryAgent = (runId?: string) => {
    if (agentActive) return;
    setHistoryRun(null);
    const target = runId || latestRun?.id;
    if (target) void retryRun(target);
  };

  // ------------------------- Apply / Reject / Undo -------------------------

  const updateChangeset = (updated: CodeChangeSet) => {
    setChangesets((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    setReviewChangeset((prev) => (prev && prev.id === updated.id ? updated : prev));
  };

  const requestDestructiveApproval = (cs: CodeChangeSet) => {
    // Avoid stacking two native Modals (sheet/diff + confirm dialog), which can fail on iOS.
    const overlayWasOpen = sheetOpen || reviewOpen;
    setSheetOpen(false);
    setReviewOpen(false);
    if (overlayWasOpen) {
      setTimeout(() => {
        if (mountedRef.current) setApprovalTarget(cs);
      }, 220);
    } else {
      setApprovalTarget(cs);
    }
  };

  const applyChangeset = async (cs: CodeChangeSet, approveDestructive = false) => {
    if (busyActionRef.current) return;
    const destructive = cs.changes.filter((c) => c.action === 'delete').map((c) => c.path);
    if (destructive.length > 0 && !approveDestructive) {
      requestDestructiveApproval(cs);
      return;
    }
    busyActionRef.current = 'apply';
    setApprovalTarget(null);
    setBusyAction('apply');
    try {
      const ok = await flushSave();
      if (!ok) return;
      const updated = await codeApi.applyChangeSet(cs.id, approveDestructive);
      updateChangeset(updated);
      await reloadFilesReconcile(selectedFile?.path ?? null);
      await refreshChangesets();
      const linkedId = updated.agent_run_id || (latestRun?.changeset_id === updated.id ? latestRun.id : null);
      if (linkedId) await refreshRun(linkedId);
      clearStream();
      setPreviewKey((k) => k + 1);
      showToast(t('code.diff.applySuccess'), 'success');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'approval_required') {
        requestDestructiveApproval(cs);
      } else {
        showToast(describeError(err, t, 'code.diff.applyError'), 'danger');
      }
    } finally {
      busyActionRef.current = null;
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const rejectChangeset = async (cs: CodeChangeSet) => {
    if (busyActionRef.current) return;
    busyActionRef.current = 'reject';
    setBusyAction('reject');
    try {
      const updated = await codeApi.rejectChangeSet(cs.id);
      updateChangeset(updated);
      await refreshChangesets();
      const linkedId = updated.agent_run_id || (latestRun?.changeset_id === updated.id ? latestRun.id : null);
      if (linkedId) await refreshRun(linkedId);
      showToast(t('code.diff.rejectSuccess'), 'success');
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    } finally {
      busyActionRef.current = null;
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const undoChangeset = async (cs: CodeChangeSet, changeId?: string) => {
    if (busyActionRef.current) return;
    busyActionRef.current = 'undo';
    setBusyAction('undo');
    try {
      if (!await flushSave()) return;
      const updated = await codeApi.undoChangeSet(cs.id,changeId);
      updateChangeset(updated);
      await reloadFilesReconcile(selectedFile?.path ?? null);
      await refreshChangesets();
      const linkedId = updated.agent_run_id || (latestRun?.changeset_id === updated.id ? latestRun.id : null);
      if (linkedId) await refreshRun(linkedId);
      setPreviewKey((k) => k + 1);
      showToast(t('code.diff.undoSuccess'), 'success');
    } catch (err) {
      showToast(describeError(err, t, 'code.diff.undoError'), 'danger');
    } finally {
      busyActionRef.current = null;
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const openReview = (cs: CodeChangeSet, fromSheet = false) => {
    setReviewChangeset(cs);
    if (fromSheet) {
      setSheetOpen(false);
      setTimeout(() => setReviewOpen(true), 180);
    } else {
      setReviewOpen(true);
    }
  };

  const handleSelectModel = (cfg: AIConfig) => {
    selectModel(cfg.id);
    clearPanelError();
  };

  const saveLabel =
    saveState === 'saving'
      ? t('code.workspace.saveSaving')
      : saveState === 'error'
        ? t('code.workspace.saveError')
        : t('code.workspace.saveSaved');
  const saveColor =
    saveState === 'error' ? colors.danger : pendingSaveRef.current || saveState === 'saving' ? colors.primaryGlow : colors.success;

  const goBack = async () => {
    if (!await flushSave()) return;
    if (router.canGoBack()) router.back();
    else router.replace('/code');
  };

  const header = (
    <PageHeader
      compact
      onBack={goBack}
      eyebrow={t('code.eyebrow')}
      title={project?.name || t('code.workspace.editorLoading')}
      right={<>
        <IconButton testID="code-history" icon="time-outline" size={36}
          accessibilityLabel={t('code.workspace.history')} onPress={()=>setHistoryOpen(true)}/>
        <ActivityButton compact />
      </>}
    />
  );

  if (loading) {
    return (
      <Screen topInset testID="code-workspace-screen">
        {header}
        <View style={{ paddingHorizontal: 14, gap: 8 }}>
          <Skeleton width="100%" height={34} radius={12} />
          <Skeleton width="100%" height={240} radius={14} />
          <Skeleton width="100%" height={120} radius={14} />
        </View>
      </Screen>
    );
  }

  if (loadError || !project) {
    return (
      <Screen topInset testID="code-workspace-screen">
        {header}
        <EmptyState
          icon="cloud-offline-outline"
          title={t('common.error')}
          body={loadError || undefined}
          action={
            <Button
              label={t('common.retry')}
              icon="refresh-outline"
              onPress={() => {
                void loadAll();
              }}
              fullWidth
            />
          }
        />
      </Screen>
    );
  }

  const tabs: { key: WorkspaceTab; label: string; icon: keyof typeof Ionicons.glyphMap; testID: string; badge?: number }[] = [
    { key: 'chat', label: t('code.agent.tabChat'), icon: 'chatbubbles-outline', testID: 'code-tab-chat' },
    { key: 'editor', label: t('code.agent.tabEditor'), icon: 'code-slash-outline', testID: 'code-tab-editor' },
    { key: 'files', label: t('code.agent.tabFiles'), icon: 'folder-open-outline', testID: 'code-tab-files' },
    {
      key: 'preview',
      label: t('code.agent.tabPreview'),
      icon: 'eye-outline',
      testID: 'code-tab-preview',
      badge: activeChangeset && activeChangeset.status === 'proposed' ? activeChangeset.changes.length : undefined,
    },
  ];

  return (
    <Screen topInset testID="code-workspace-screen">
      {header}

      {/* Slim workspace tabs */}
      <View style={styles.tabs} testID="code-tabs">
        {tabs.map((item) => {
          const active = tab === item.key;
          return (
            <Pressable
              key={item.key}
              testID={item.testID}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => switchTab(item.key)}
              style={({ pressed }) => [styles.tab, active && styles.tabActive, pressed && { opacity: 0.8 }]}
            >
              {width>=390 && <Ionicons name={item.icon} size={14} color={active ? colors.primaryGlow : colors.textSecondary} />}
              <AppText
                numberOfLines={1}
                maxFontSizeMultiplier={1.25}
                style={{
                  color: active ? colors.primaryGlow : colors.textSecondary,
                  fontFamily: active ? fonts.semibold : fonts.medium,
                  fontSize: 11.5,
                  lineHeight: 15,
                }}
              >
                {item.label}
              </AppText>
              {item.badge ? (
                <View style={styles.tabBadge}>
                  <AppText style={{ color: colors.white, fontFamily: fonts.bold, fontSize: 8, lineHeight: 10 }}>
                    {item.badge}
                  </AppText>
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </View>

      {tab === 'files' ? (
        <View style={{ flex: 1, paddingBottom: Math.max(insets.bottom, 0) }}>
        <CodeFilesTab
          files={files}
          activeChangeset={activeChangeset}
          latestRun={latestRun}
          workingFiles={workingFiles}
          liveStream={liveStream}
          onOpenFile={(file) => void openFileFromTab(file)}
          onAddFile={openAddFile}
          onDeleteFile={setFileToDelete}
          onRename={file => {
            setMoving(file);
            setNewFilePath(file.path);
            setNewFileError(null);
            setNewFileOpen(true);
          }}
          onOpenDiff={(cs) => openReview(cs)}
          onGoChat={() => switchTab('chat')}
        />
        </View>
      ) : tab === 'preview' ? (
        <View style={{ flex: 1, paddingBottom: Math.max(insets.bottom, 0) }}>
        <CodePreviewTab
          projectName={project.name}
          files={files}
          previewKey={previewKey}
          onReload={() => {
            void flushSave();
            setPreviewKey((k) => k + 1);
          }}
          onFullscreen={openFullscreenPreview}
          onExport={() => void handleExport()}
          exporting={exporting}
          onAddFile={openAddFile}
          activeChangeset={activeChangeset}
        />
        </View>
      ) : tab === 'editor' ? (
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1, paddingBottom: insets.bottom }} testID="code-editor-tab">
          {/* Compact editor toolbar: explorer toggle + primary actions */}
          <View style={styles.editorToolbar}>
            <Pressable
              testID="editor-files-toggle"
              accessibilityRole="button"
              accessibilityState={{ expanded: editorFilesOpen }}
              accessibilityLabel={t('code.agent.tabFiles')}
              onPress={() => setEditorFilesOpen((v) => !v)}
              style={({ pressed }) => [styles.explorerToggle, editorFilesOpen && styles.explorerToggleOpen, pressed && { opacity: 0.8 }]}
            >
              <Ionicons name="folder-open-outline" size={14} color={colors.primaryGlow} />
              <AppText variant="mono" numberOfLines={1} maxFontSizeMultiplier={1.25} style={{ flex: 1, color: colors.text, fontSize: 10.5 }}>
                {selectedFile ? selectedFile.path : t('code.workspace.noFile')}
              </AppText>
              <Ionicons name={editorFilesOpen ? 'chevron-up' : 'chevron-down'} size={13} color={colors.textSecondary} />
            </Pressable>
            <Button
              testID="open-preview-button"
              label={t('code.workspace.livePreview')}
              icon="play-outline"
              variant="soft"
              size="sm"
              onPress={openPreviewTab}
            />
            <IconButton
              testID="export-zip-button"
              icon={exporting ? 'hourglass-outline' : 'download-outline'}
              size={32}
              disabled={exporting}
              accessibilityLabel={t('code.workspace.exportZip')}
              onPress={() => void handleExport()}
            />
            {canRun ? (
              <IconButton
                testID="run-code-button"
                icon={running ? 'hourglass-outline' : 'play-circle-outline'}
                size={32}
                disabled={running}
                accessibilityLabel={running ? t('code.workspace.running') : t('code.workspace.runCode')}
                onPress={() => void runCode()}
              />
            ) : null}
          </View>

          {editorFilesOpen ? (
          <View style={styles.filesBarWrap}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filesBar}
              keyboardShouldPersistTaps="handled"
            >
              <Pressable
                testID="editor-files-button"
                accessibilityRole="button"
                onPress={() => switchTab('files')}
                style={({ pressed }) => [styles.fileChip, pressed && { opacity: 0.75 }]}
              >
                <Ionicons name="folder-open-outline" size={14} color={colors.primaryGlow} />
                <AppText style={[styles.fileChipText, { color: colors.primaryGlow }]}>
                  {t('code.agent.tabFiles')}
                </AppText>
              </Pressable>
              {files.map((file) => {
                const active = file.id === selectedFileId;
                const working =
                  agentActive && (workingFiles.includes(file.path) || liveStream?.path === file.path);
                const staged =
                  activeChangeset?.status === 'proposed' && activeChangeset.changes.some((c) => c.path === file.path);
                return (
                  <Pressable
                    key={file.id}
                    testID={`file-chip-${file.path}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => void selectFile(file)}
                    style={({ pressed }) => [
                      styles.fileChip,
                      active && styles.fileChipActive,
                      staged && !active && { borderColor: colors.warning },
                      pressed && { opacity: 0.8 },
                    ]}
                  >
                    {working ? (
                      <ActivityIndicator size="small" color={colors.primaryGlow} style={{ transform: [{ scale: 0.55 }] }} />
                    ) : (
                      <Ionicons name={fileIcon(file.path)} size={14} color={active ? colors.primaryGlow : colors.textSecondary} />
                    )}
                    <AppText
                      numberOfLines={1}
                      maxFontSizeMultiplier={1.3}
                      style={[styles.fileChipText, { color: active ? colors.text : colors.textSecondary }]}
                    >
                      {baseName(file.path)}
                    </AppText>
                    {staged ? <View style={styles.stagedDot} /> : null}
                  </Pressable>
                );
              })}
              <Pressable
                testID="add-file-chip"
                accessibilityRole="button"
                accessibilityLabel={t('code.workspace.addFile')}
                onPress={openAddFile}
                style={({ pressed }) => [styles.fileChip, pressed && { opacity: 0.75 }]}
              >
                <Ionicons name="add" size={15} color={colors.primaryGlow} />
              </Pressable>
            </ScrollView>
          </View>
          ) : null}

          {workingOnSelected && selectedFile ? (
            <View style={styles.workingBanner}>
              <ActivityIndicator size="small" color={colors.primaryGlow} />
              <AppText variant="small" color={colors.primaryGlow} numberOfLines={1} style={{ flex: 1, fontSize: 12 }}>
                {t('code.agent.workingOnFile', { path: selectedFile.path })}
              </AppText>
              <Pressable onPress={() => switchTab('chat')} hitSlop={6}>
                <AppText variant="small" color={colors.primaryGlow} style={{ fontSize: 12, textDecorationLine: 'underline' }}>
                  {t('code.agent.liveStreamTitle')}
                </AppText>
              </Pressable>
            </View>
          ) : null}

          {stagedChangeForSelected && activeChangeset ? (
            <View style={styles.stagedBanner}>
              <Ionicons name="git-compare-outline" size={15} color={colors.warning} />
              <AppText variant="small" color={colors.warning} numberOfLines={2} style={{ flex: 1, fontSize: 12 }}>
                {t('code.agent.stagedBanner')}
              </AppText>
              <Pressable onPress={() => openReview(activeChangeset)} hitSlop={6}>
                <AppText variant="small" color={colors.warning} style={{ fontSize: 12, textDecorationLine: 'underline' }}>
                  {t('code.agent.openDiff')}
                </AppText>
              </Pressable>
            </View>
          ) : null}

          <View style={styles.editorCard}>
            <View style={styles.editorBar}>
              <Ionicons
                name={selectedFile ? fileIcon(selectedFile.path) : 'code-slash-outline'}
                size={15}
                color={colors.primaryGlow}
              />
              <AppText variant="mono" color={colors.text} numberOfLines={1} style={{ flex: 1, fontSize: 11.5 }}>
                {selectedFile ? selectedFile.path : t('code.workspace.noFile')}
              </AppText>
              <Pressable
                accessibilityRole={saveState === 'error' ? 'button' : 'text'}
                accessibilityLabel={saveLabel}
                accessibilityHint={saveState === 'error' ? t('common.retry') : undefined}
                onPress={saveState === 'error' ? () => void flushSave() : undefined}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}
              >
                {saveState === 'saving' ? (
                  <ActivityIndicator
                    size="small"
                    color={saveColor}
                    style={{ transform: [{ scale: 0.6 }] }}
                  />
                ) : (
                  <Ionicons
                    name={saveState === 'error' ? 'alert-circle-outline' : 'checkmark-circle-outline'}
                    size={14}
                    color={saveColor}
                  />
                )}
                <AppText style={{ color: saveColor, fontFamily: fonts.medium, fontSize: 11 }}>{saveLabel}</AppText>
              </Pressable>
              {selectedFile && <>
                <IconButton icon="copy-outline" size={34} variant="ghost" accessibilityLabel={t('common.copy')}
                  onPress={() => void Clipboard.setStringAsync(draft).then(()=>showToast(t('common.copied'),'success'))
                    .catch(()=>showToast(t('errors.generic'),'danger'))} />
                <IconButton icon="download-outline" size={34} variant="ghost" accessibilityLabel={t('common.download')}
                  onPress={() => void shareSource(baseName(selectedFile.path),draft).catch(()=>showToast(t('errors.exportFailed'),'danger'))} />
              </>}
            </View>
            <View style={{ flex: 1, minHeight: 160 }}>
              {selectedFile ? (
                <CodeEditor
                  key={selectedFile.id}
                  value={draft}
                  onChangeText={handleEditorChange}
                  language={selectedFile.language}
                  testID="code-editor"
                />
              ) : (
                <EmptyState icon="document-text-outline" title={t('code.workspace.noFile')} compact />
              )}
            </View>
          </View>
        </KeyboardAvoidingView>
      ) : (
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior="padding"
          keyboardVerticalOffset={0}
          testID="code-chat-tab"
        >
          {/* Chat header with model + mode */}
          <View style={styles.chatTop}>
            <AssistantAvatar size={24} />
            <View style={{ flex: 1 }}>
              <AppText variant="smallMedium" style={{ fontSize: 13 }}>
                {aiName}
              </AppText>
              <AppText style={{ color: agentMode ? colors.success : colors.warning, fontFamily: fonts.medium, fontSize: 10.5, marginTop: 1 }}>
                {agentMode ? t('code.agent.modeAgent') : t('code.agent.modeChat')}
              </AppText>
            </View>
            <Pressable
              testID="code-model-button"
              accessibilityRole="button"
              onPress={() => {
                setPickerOpen(true);
                void loadModels(selectedId);
              }}
              style={({ pressed }) => [styles.modelChip, pressed && { opacity: 0.75 }]}
            >
              <View style={[styles.modelDot, !selectedConfig && { backgroundColor: colors.textSecondary }]} />
              <AppText
                numberOfLines={1}
                style={{ color: selectedConfig ? colors.text : colors.textSecondary, fontFamily: fonts.medium, fontSize: 11.5 }}
              >
                {selectedConfig ? selectedConfig.name : t('code.workspace.selectModel')}
              </AppText>
              <Ionicons name="chevron-down" size={13} color={colors.textSecondary} />
            </Pressable>
          </View>

          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={styles.chatScroll}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {!latestRun ? (
              <>
                <EmptyState
                  icon="sparkles-outline"
                  title={aiName}
                  body={t('code.workspace.assistantEmpty')}
                  compact
                  style={{ paddingTop: 34 }}
                />
                {selectedConfig && !agentMode ? (
                  <View style={styles.limitBox}>
                    <Ionicons name="information-circle-outline" size={16} color={colors.warning} />
                    <View style={{ flex: 1 }}>
                      <AppText style={{ color: colors.warning, fontFamily: fonts.semibold, fontSize: 12.5 }}>
                        {t('code.agent.limitationTitle')}
                      </AppText>
                      <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 3, fontSize: 12 }}>
                        {t('code.agent.limitationBody')}
                      </AppText>
                    </View>
                  </View>
                ) : null}
                <AppText variant="small" color={colors.textSecondary} align="center" style={{ marginTop: 10, fontSize: 12 }}>
                  {t('code.agent.idleHint')}
                </AppText>
              </>
            ) : (
              <>
                {/* User task bubble */}
                <View style={styles.taskWrap}>
                  <View style={styles.taskBubble}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 5 }}>
                      <Ionicons name="person-outline" size={12} color={colors.primaryGlow} />
                      <AppText variant="eyebrow" color={colors.primaryGlow} style={{ fontSize: 9 }}>
                        {t('code.agent.taskPromptLabel').toUpperCase()} · {formatClock(latestRun.created_at)}
                      </AppText>
                    </View>
                    <AppText style={{ fontSize: 14.5, lineHeight: 21 }}>{latestRun.prompt}</AppText>
                  </View>
                </View>

                {latestRun.mode === 'chat' ? (
                  <View style={styles.limitBox}>
                    <Ionicons name="information-circle-outline" size={16} color={colors.warning} />
                    <View style={{ flex: 1 }}>
                      <AppText style={{ color: colors.warning, fontFamily: fonts.semibold, fontSize: 12.5 }}>
                        {t('code.agent.limitationTitle')}
                      </AppText>
                      <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 3, fontSize: 12 }}>
                        {t('code.agent.limitationBody')}
                      </AppText>
                    </View>
                  </View>
                ) : null}

                {/* Live streaming code / active step */}
                {agentActive ? (
                  <View style={styles.streamCard} testID="code-live-stream">
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <View style={styles.streamIcon}>
                        <ActivityIndicator size="small" color={colors.primaryGlow} style={{ transform: [{ scale: 0.8 }] }} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <AppText style={{ color: colors.primaryGlow, fontFamily: fonts.semibold, fontSize: 13 }}>
                          {liveStream
                            ? t('code.agent.liveStreamTitle')
                            : t(`activity.stages.${latestRun.activity || 'thinking'}`)}
                        </AppText>
                        <AppText variant="small" color={colors.textSecondary} numberOfLines={1} style={{ fontSize: 12, marginTop: 1 }}>
                          {liveStream
                            ? t('code.agent.workingOnFile', { path: liveStream.path })
                            : latestRun.summary || t('code.agent.idleHint')}
                        </AppText>
                      </View>
                      {liveStream ? (
                        <Badge
                          label={
                            liveStream.action === 'create'
                              ? t('code.agent.fileCreated')
                              : liveStream.action === 'delete'
                                ? t('code.agent.fileDeleted')
                                : t('code.agent.fileModified')
                          }
                          tone={liveStream.action === 'create' ? 'success' : liveStream.action === 'delete' ? 'danger' : 'primary'}
                          compact
                        />
                      ) : null}
                    </View>
                    <Shimmer height={3} style={{ marginTop: 10 }} />
                    {liveStream ? (
                      <>
                        <View style={styles.streamFileRow}>
                          <Ionicons name={fileIcon(liveStream.path)} size={13} color={colors.primaryGlow} />
                          <AppText variant="mono" color={colors.text} style={{ fontSize: 11, flex: 1 }} numberOfLines={1}>
                            {liveStream.path}
                          </AppText>
                          <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5 }}>
                            {t('code.agent.fileWorking').toUpperCase()}
                          </AppText>
                        </View>
                        <ScrollView style={styles.streamCodeBox} nestedScrollEnabled showsVerticalScrollIndicator={false}>
                          <AppText variant="mono" color={colors.text} selectable style={{ fontSize: 11, lineHeight: 16 }}>
                            {liveStream.content.slice(-3500) || ' '}
                          </AppText>
                        </ScrollView>
                      </>
                    ) : (workingFiles || []).length > 0 ? (
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 9 }}>
                        {(workingFiles || []).slice(-6).map((file) => (
                          <View key={file} style={styles.workingFileChip}>
                            <Ionicons name="document-text-outline" size={11} color={colors.primaryGlow} />
                            <AppText variant="mono" color={colors.primaryGlow} style={{ fontSize: 10 }}>
                              {file}
                            </AppText>
                          </View>
                        ))}
                      </View>
                    ) : null}
                  </View>
                ) : null}

                {/* Proposed / applied changeset */}
                {activeChangeset ? (
                  <View style={styles.changeCard} testID="active-changeset-card">
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                      {(() => {
                        const meta = statusBadge(activeChangeset.status, t);
                        return <Badge label={meta.label} tone={meta.tone} icon={meta.icon} compact />;
                      })()}
                      <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10.5 }}>
                        {t('code.workspace.changesCount', { count: activeChangeset.changes.length })}
                      </AppText>
                      <View style={{ flex: 1 }} />
                      <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10 }}>
                        {formatRelative(activeChangeset.created_at, t)}
                      </AppText>
                    </View>
                    <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 7, fontSize: 12.5 }}>
                      {activeChangeset.explanation || t('code.workspace.noChanges')}
                    </AppText>
                    {activeChangeset.changes.length > 0 ? (
                      <View style={{ gap: 5, marginTop: 8 }}>
                        {activeChangeset.changes.slice(0, 6).map((change) => (
                          <View key={change.id} style={styles.changeRow}>
                            <Ionicons name={fileIcon(change.path)} size={13} color={colors.primaryGlow} />
                            <AppText variant="mono" color={colors.text} numberOfLines={1} style={{ flex: 1, fontSize: 11 }}>
                              {change.path}
                            </AppText>
                            <Badge
                              label={changeActionLabel(change.action, t)}
                              tone={change.action === 'delete' ? 'danger' : change.action === 'create' ? 'success' : 'warning'}
                              compact
                            />
                            <ChangeStats change={change} t={t} />
                          </View>
                        ))}
                        {activeChangeset.changes.length > 6 ? (
                          <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 11.5 }}>
                            +{activeChangeset.changes.length - 6} {t('common.files').toLowerCase()}
                          </AppText>
                        ) : null}
                      </View>
                    ) : null}
                    {activeChangeset.status === 'proposed' && activeChangeset.requires_approval ? (
                      <View style={styles.warnInline}>
                        <Ionicons name="alert-circle-outline" size={14} color={colors.warning} />
                        <AppText variant="small" color={colors.warning} style={{ flex: 1, fontSize: 12 }}>
                          {t('code.agent.approvalRequiredShort')} · {t('code.agent.waitingApprovalHint')}
                        </AppText>
                      </View>
                    ) : null}
                    <View style={styles.changeActions}>
                      <Button
                        testID="review-diff-button"
                        label={t('code.agent.viewDiff')}
                        icon="git-compare-outline"
                        variant="secondary"
                        size="sm"
                        onPress={() => openReview(activeChangeset)}
                      />
                      {activeChangeset.status === 'proposed' ? (
                        <>
                          <Button
                            testID="apply-changes-button"
                            label={t('code.agent.applyChanges')}
                            icon="checkmark-outline"
                            size="sm"
                            loading={busyAction === 'apply'}
                            disabled={!!busyAction}
                            onPress={() => void applyChangeset(activeChangeset)}
                          />
                          <Button
                            testID="reject-changes-button"
                            label={t('code.agent.rejectChanges')}
                            icon="close-outline"
                            variant="danger"
                            size="sm"
                            loading={busyAction === 'reject'}
                            disabled={!!busyAction}
                            onPress={() => void rejectChangeset(activeChangeset)}
                          />
                        </>
                      ) : activeChangeset.status === 'applied' ? (
                        <Button
                          testID="undo-changes-button"
                          label={t('code.agent.undoChanges')}
                          icon="arrow-undo-outline"
                          variant="danger"
                          size="sm"
                          loading={busyAction === 'undo'}
                          disabled={!!busyAction}
                          onPress={() => void undoChangeset(activeChangeset)}
                        />
                      ) : null}
                    </View>
                  </View>
                ) : null}

                {/* Failure / stop state */}
                {latestRun && (latestRun.status === 'failed' || latestRun.status === 'cancelled') ? (
                  <View style={styles.failCard} testID="code-run-failed">
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Ionicons
                        name={latestRun.status === 'failed' ? 'alert-circle' : 'stop-circle'}
                        size={18}
                        color={latestRun.status === 'failed' ? colors.danger : colors.textSecondary}
                      />
                      <AppText
                        style={{
                          color: latestRun.status === 'failed' ? colors.danger : colors.textSecondary,
                          fontFamily: fonts.semibold,
                          fontSize: 13.5,
                          flex: 1,
                        }}
                      >
                        {latestRun.status === 'failed' ? t('activity.failed') : t('activity.stopped')}
                      </AppText>
                    </View>
                    <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 6, fontSize: 12.5 }}>
                      {latestRun.summary}
                    </AppText>
                    <Button label={t('code.agent.viewLogs')} icon="document-text-outline" variant="secondary"
                      onPress={()=>{setHistoryRun(null);setSheetOpen(true);}} />
                    <Button
                      testID="code-chat-retry"
                      label={retrying ? t('code.agent.retrying') : t('code.agent.retry')}
                      icon="refresh-outline"
                      variant="secondary"
                      size="sm"
                      loading={retrying}
                      onPress={() => retryAgent()}
                      style={{ marginTop: 10, alignSelf: 'flex-start' }}
                    />
                  </View>
                ) : null}

                {/* Completed without pending changeset */}
                {latestRun && latestRun.status === 'completed' && !activeChangeset ? (
                  <View style={styles.doneCard} testID="code-run-completed">
                    <Ionicons name="checkmark-circle" size={17} color={colors.success} />
                    <View style={{ flex: 1 }}>
                      <AppText style={{ color: colors.success, fontFamily: fonts.semibold, fontSize: 13 }}>
                        {t('activity.completed')}
                      </AppText>
                      <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 3, fontSize: 12 }}>
                        {latestRun.summary}
                      </AppText>
                    </View>
                  </View>
                ) : null}
              </>
            )}
          </ScrollView>

          <View style={{ paddingHorizontal: 12, paddingBottom: Math.max(insets.bottom, 8) }}>
            {panelError ? (
              <View style={styles.panelError} testID="code-assistant-error">
                <Ionicons name="alert-circle-outline" size={14} color={colors.danger} />
                <AppText variant="small" color={colors.danger} style={{ flex: 1, fontSize: 12 }}>
                  {panelError}
                </AppText>
                <Ionicons name="close" size={15} color={colors.danger} onPress={clearPanelError} suppressHighlighting />
              </View>
            ) : null}

            <CodeActivityBar
              run={latestRun}
              elapsedMs={elapsedMs}
              isAgentMode={agentMode}
              active={agentActive}
              stopping={stopping}
              onOpen={() => {setHistoryRun(null);setSheetOpen(true);}}
              onStop={stopActiveRun}
            />

            <View style={styles.promptRow}>
              <Input
                testID="code-ai-input"
                value={prompt}
                onChangeText={(text) => {
                  setPrompt(text);
                  clearPanelError();
                }}
                placeholder={t('code.workspace.assistantPlaceholder')}
                multiline
                editable={!agentActive && !startingRun}
                containerStyle={{ flex: 1 }}
                inputStyle={{ minHeight: 38, fontSize: 13.5, lineHeight: 19 }}
              />
              <Pressable
                testID="code-ai-send"
                accessibilityRole="button"
                accessibilityLabel={t('code.agent.runAgentCta')}
                disabled={agentActive || startingRun || !prompt.trim()}
                onPress={() => void sendPrompt()}
                style={({ pressed }) => [
                  styles.aiSendBtn,
                  (agentActive || startingRun || !prompt.trim()) && { opacity: 0.45 },
                  pressed && { opacity: 0.8 },
                ]}
              >
                {startingRun ? (
                  <ActivityIndicator size="small" color={colors.white} />
                ) : (
                  <Ionicons name="arrow-up" size={19} color={colors.white} />
                )}
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      )}

      {/* Modals & sheets */}
      <ModelPickerSheet
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        configs={modelConfigs}
        loading={modelsLoading}
        error={modelsError}
        selectedId={selectedId}
        onSelect={handleSelectModel}
        onRetry={() => void loadModels(selectedId)}
      />

      <BottomSheet
        visible={historyOpen}
        onClose={() => setHistoryOpen(false)}
        title={t('code.workspace.changesetsTitle')}
        subtitle={t('code.diff.historyHint')}
        testID="changeset-history-sheet"
        footer={<Button label={t('common.close')} variant="secondary" onPress={() => setHistoryOpen(false)} fullWidth />}
      >
        <AppText variant="smallMedium">{t('code.agent.iterations')}</AppText>
        <View style={{flexDirection:'row',gap:6,marginVertical:8}}>
          {[1,2,3,4,5].map(limit=><Button key={limit} label={String(limit)}
            variant={agent.maxIterations===limit?'primary':'secondary'} style={{flex:1}}
            onPress={()=>agent.setMaxIterations(limit)}/>)}
        </View>
        {runs.map(item=><Pressable key={item.id} accessibilityRole="button"
          style={[styles.historyRow,{marginBottom:8}]} onPress={()=>{
            setHistoryOpen(false);
            setHistoryRun(item.id);
            setTimeout(()=>{if(mountedRef.current)setSheetOpen(true);},220);
          }}>
          <View style={{flex:1}}>
            <AppText variant="smallMedium" numberOfLines={2}>{item.prompt}</AppText>
            <AppText variant="small" color={colors.textSecondary} numberOfLines={2}>{item.summary}</AppText>
          </View>
          <Ionicons name="document-text-outline" color={colors.primaryGlow} size={18}/>
        </Pressable>)}
        {!changesets.length && !runs.length ? (
          <EmptyState
            icon="time-outline"
            title={t('code.workspace.history')}
            body={t('code.workspace.assistantEmpty')}
            compact
          />
        ) : (
          <View style={{ gap: 8 }}>
            {changesets.map((cs) => {
              const meta = statusBadge(cs.status, t);
              return (
                <Pressable
                  key={cs.id}
                  accessibilityRole="button"
                  onPress={() => {
                    setHistoryOpen(false);
                    setTimeout(()=>{if (mountedRef.current) openReview(cs);},220);
                  }}
                  style={({ pressed }) => [styles.historyRow, pressed && { opacity: 0.82 }]}
                >
                  <View style={{ flex: 1, gap: 5 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                      <Badge label={meta.label} tone={meta.tone} icon={meta.icon} compact />
                      <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10 }}>
                        {formatRelative(cs.created_at, t)}
                      </AppText>
                      {cs.requires_approval ? (
                        <Badge label={t('code.agent.approvalRequiredShort')} tone="warning" compact />
                      ) : null}
                    </View>
                    <AppText variant="small" numberOfLines={2} style={{ fontSize: 12.5 }}>
                      {cs.explanation || t('code.workspace.noChanges')}
                    </AppText>
                    <AppText variant="mono" color={colors.textSecondary} numberOfLines={1} style={{ fontSize: 10.5 }}>
                      {cs.changes.map((c) => c.path).join(' · ') || t('code.workspace.noChanges')}
                    </AppText>
                  </View>
                  <Ionicons name="chevron-forward" size={17} color={colors.textSecondary} />
                </Pressable>
              );
            })}
          </View>
        )}
      </BottomSheet>

      <BottomSheet
        visible={newFileOpen}
        onClose={() => {
          if (!creatingFile) setNewFileOpen(false);
        }}
        title={t(moving ? 'code.workspace.move' : 'code.workspace.newFileTitle')}
        subtitle={t('code.workspace.newFileHint')}
        testID="new-file-sheet"
        footer={
          <Button
            testID="create-file-submit"
            label={creatingFile ? t('common.saving') : t(moving ? 'common.save' : 'code.workspace.newFileCreate')}
            icon="add"
            loading={creatingFile}
            onPress={() => void createFile()}
            fullWidth
          />
        }
      >
        <Input
          testID="new-file-path-input"
          label={t('code.workspace.newFileTitle')}
          placeholder={t('code.workspace.newFilePlaceholder')}
          value={newFilePath}
          onChangeText={(text) => {
            setNewFilePath(text);
            if (newFileError) setNewFileError(null);
          }}
          autoCapitalize="none"
          autoCorrect={false}
          leftIcon="document-text-outline"
          error={newFileError}
        />
      </BottomSheet>

      <DiffReviewSheet
        visible={reviewOpen}
        changeset={reviewChangeset}
        onClose={() => setReviewOpen(false)}
        onApply={(cs) => void applyChangeset(cs)}
        onReject={(cs) => void rejectChangeset(cs)}
        onUndo={(cs, changeId) => void undoChangeset(cs,changeId)}
        busyAction={busyAction}
      />

      <ConfirmDialog
        visible={!!fileToDelete}
        title={t('code.workspace.deleteFileTitle')}
        body={t('code.workspace.deleteFileBody', { path: fileToDelete?.path || '' })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deletingFile}
        onCancel={() => setFileToDelete(null)}
        onConfirm={() => void confirmDeleteFile()}
      />

      <ConfirmDialog
        visible={!!approvalTarget}
        title={t('code.agent.approvalRequiredTitle')}
        body={t('code.agent.approvalRequiredBody', {
          files: approvalTarget
            ? approvalTarget.changes
                .filter((c) => c.action === 'delete')
                .map((c) => c.path)
                .join(', ')
            : '',
        })}
        confirmLabel={t('code.agent.applyChanges')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        icon="warning-outline"
        loading={busyAction === 'apply'}
        onCancel={() => setApprovalTarget(null)}
        onConfirm={() => {
          if (approvalTarget) void applyChangeset(approvalTarget, true);
        }}
      />

      <BottomSheet
        visible={runtimeSheetOpen}
        onClose={() => setRuntimeSheetOpen(false)}
        title={t('code.workspace.outputTitle')}
        subtitle={
          runtimeOutput
            ? `${runtimeEntry || ''} · ${runtimeOutput.duration_ms} ms · exit ${runtimeOutput.exit_code ?? '-'}`
            : undefined
        }
        testID="runtime-output-sheet"
        footer={<Button label={t('common.close')} variant="secondary" onPress={() => setRuntimeSheetOpen(false)} fullWidth />}
      >
        {runtimeOutput ? (
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', gap: 7, flexWrap: 'wrap' }}>
              <Badge
                label={runtimeOutput.ok ? 'OK' : runtimeOutput.timed_out ? 'TIMEOUT' : 'FAILED'}
                tone={runtimeOutput.ok ? 'success' : 'danger'}
                icon={runtimeOutput.ok ? 'checkmark-circle-outline' : 'alert-circle-outline'}
              />
            </View>
            <View style={styles.outputBox}>
              <AppText variant="eyebrow" color={colors.textSecondary} style={{ marginBottom: 5 }}>
                STDOUT
              </AppText>
              <AppText variant="mono" color={colors.text} selectable style={{ fontSize: 12 }}>
                {runtimeOutput.stdout || '—'}
              </AppText>
            </View>
            {runtimeOutput.stderr ? (
              <View style={[styles.outputBox, { borderColor: 'rgba(248,113,113,0.3)' }]}>
                <AppText variant="eyebrow" color={colors.danger} style={{ marginBottom: 5 }}>
                  STDERR
                </AppText>
                <AppText variant="mono" color={colors.danger} selectable style={{ fontSize: 12 }}>
                  {runtimeOutput.stderr}
                </AppText>
              </View>
            ) : null}
          </View>
        ) : null}
      </BottomSheet>

      <CodeActivitySheet
        visible={sheetOpen}
        onClose={() => {setHistoryRun(null);setSheetOpen(false);}}
        run={panelRun}
        changeset={panelChanges}
        elapsedMs={panelRun===latestRun?elapsedMs:panelRun?.duration_ms ?? 0}
        onStop={()=>void cancelRun(panelRun?.id)}
        onRetry={() => retryAgent(panelRun?.id)}
        onOpenDiff={() => {
          if (panelChanges) openReview(panelChanges, true);
        }}
        onApply={() => {
          if (panelChanges) void applyChangeset(panelChanges);
        }}
        onReject={() => {
          if (panelChanges) void rejectChangeset(panelChanges);
        }}
        onUndo={() => {
          if (panelChanges) void undoChangeset(panelChanges);
        }}
        busyAction={busyAction}
        stopping={stopping}
        retrying={retrying}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  tabs: {
    flexDirection: 'row',
    gap: 2,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSoft,
  },
  tab: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 4,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabActive: {
    borderBottomColor: colors.primary,
  },
  tabBadge: {
    minWidth: 14,
    height: 14,
    paddingHorizontal: 3,
    borderRadius: 7,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filesBarWrap: {
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSoft,
  },
  filesBar: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    gap: 5,
    alignItems: 'center',
  },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 32,
    paddingHorizontal: 10,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    maxWidth: 170,
  },
  fileChipActive: {
    backgroundColor: colors.primarySoft,
    borderColor: colors.primaryBorder,
  },
  fileChipText: {
    fontFamily: fonts.medium,
    fontSize: 12,
    lineHeight: 16,
  },
  stagedDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.warning,
    marginLeft: 1,
  },
  editorToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingTop: 7,
    paddingBottom: 6,
  },
  explorerToggle: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 32,
    paddingHorizontal: 9,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  explorerToggleOpen: {
    borderColor: colors.primaryBorder,
    backgroundColor: colors.primarySofter,
  },
  workingBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 12,
    marginBottom: 6,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySofter,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  stagedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 12,
    marginBottom: 6,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: radii.sm,
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: 'rgba(251,191,107,0.3)',
  },
  editorCard: {
    flex: 1,
    minHeight: 180,
    marginHorizontal: 12,
    marginBottom: 8,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: '#101017',
    overflow: 'hidden',
  },
  editorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 34,
    paddingLeft: 10,
    paddingRight: 2,
    backgroundColor: colors.elevated,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  chatTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 14,
    paddingTop: 2,
    paddingBottom: 6,
  },
  modelChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 28,
    maxWidth: 138,
    paddingHorizontal: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  modelDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.primary,
  },
  chatScroll: {
    paddingHorizontal: 12,
    paddingTop: 4,
    paddingBottom: 10,
    gap: 8,
  },
  taskWrap: {
    alignItems: 'flex-end',
  },
  taskBubble: {
    maxWidth: '92%',
    backgroundColor: 'rgba(139, 92, 246, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(139, 92, 246, 0.36)',
    borderRadius: radii.lg,
    borderBottomRightRadius: 6,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  limitBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    padding: 9,
    borderRadius: radii.md,
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: 'rgba(251,191,107,0.3)',
  },
  streamCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    padding: 10,
  },
  streamIcon: {
    width: 32,
    height: 32,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  streamFileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
    marginBottom: 6,
  },
  streamCodeBox: {
    maxHeight: 150,
    backgroundColor: '#101017',
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  workingFileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radii.xs,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  changeCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 10,
  },
  changeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  changeActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 10,
  },
  warnInline: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    marginTop: 9,
    paddingHorizontal: 9,
    paddingVertical: 7,
    borderRadius: radii.sm,
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: 'rgba(251,191,107,0.3)',
  },
  failCard: {
    backgroundColor: colors.dangerSoft,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
    padding: 10,
  },
  doneCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    backgroundColor: colors.successSoft,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: 'rgba(110,231,183,0.3)',
    padding: 10,
  },
  panelError: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
    borderRadius: radii.sm,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 8,
  },
  promptRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
  },
  aiSendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 3,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    padding: 9,
    borderRadius: radii.md,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  outputBox: {
    backgroundColor: '#101017',
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
  },
});
