import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ChatComposer } from '@/components/chat/ChatComposer';
import { MessageBubble, UserBubble } from '@/components/chat/MessageBubble';
import { AttachmentPickerSheet } from '@/components/sheets/AttachmentPickerSheet';
import { ModelPickerSheet } from '@/components/sheets/ModelPickerSheet';
import { ActivityButton } from '@/components/ui/ActivityButton';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { Skeleton } from '@/components/ui/Shimmer';
import { useKeyboardVisible } from '@/hooks/useKeyboardVisible';
import { useModelConfigs } from '@/hooks/useModelConfigs';
import { useI18n } from '@/i18n';
import {
  ApiError,
  chatApi,
  resolveUrl,
  type SSEEvent,
} from '@/lib/api';
import { describeCode, describeError, isAbortError } from '@/lib/errors';
import {
  DOCUMENT_EXTENSIONS,
  IMAGE_EXTENSIONS,
  MAX_UPLOAD_BYTES,
  isAllowed,
  uploadPickedFile,
  type PickedFile,
} from '@/lib/files';
import { formatBytes } from '@/lib/format';
import { useActivity } from '@/store/activity';
import { useAuth } from '@/store/auth';
import { takePendingSend, type PendingSend } from '@/store/pendingSend';
import { useToast } from '@/store/toast';
import { colors, fonts, radii } from '@/theme';
import type {
  ActivityDetail,
  ActivityStage,
  AIConfig,
  AttachmentRef,
  Chat,
  ChatDetail,
  ChatSendOptions,
  Message,
  StoredFile,
} from '@/types/api';

interface StreamingState {
  taskId: string;
  content: string;
  stage: ActivityStage;
  detail: ActivityDetail | null;
  sources: Message['sources'];
  images: StoredFile[];
  isRegenerate: boolean;
  targetId: string | null;
  modelName: string;
}

type GenerationMode =
  | { kind: 'send'; localUserId: string; rollback: { content: string; attachments: AttachmentRef[] } }
  | { kind: 'regenerate'; targetId: string };

export default function ChatConversationScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const chatId = String(params.id || '');
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  const { t } = useI18n();
  const { user } = useAuth();
  const { showToast } = useToast();
  const { startTask, updateTask, finishTask } = useActivity();
  const models = useModelConfigs();
  const { load: loadModels, configs: modelConfigs, selectedConfig, selectedId, select: selectModel } = models;

  const [chat, setChat] = useState<ChatDetail | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [pending, setPending] = useState<AttachmentRef[]>([]);
  const [uploading, setUploading] = useState(false);
  const [webSearch, setWebSearch] = useState(false);
  const [imageMode, setImageMode] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [streaming, setStreaming] = useState<StreamingState | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<Message | null>(null);

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const atBottomRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const genIdRef = useRef<string | null>(null);
  const taskIdRef = useRef<string | null>(null);
  const busyRef = useRef(false);
  const stoppingRef = useRef(false);
  const anyEventRef = useRef(false);
  const streamRef = useRef<StreamingState | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<PendingSend | null>(null);
  const requestStopRef = useRef<() => void>(() => undefined);
  const mountedRef = useRef(true);

  const aiName = (user?.ai_nickname || '').trim() || 'Clandev';

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    };
  }, []);

  const clearFlush = useCallback(() => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
  }, []);

  const cleanupStream = useCallback(() => {
    clearFlush();
    streamRef.current = null;
    abortRef.current = null;
    genIdRef.current = null;
    taskIdRef.current = null;
    busyRef.current = false;
    stoppingRef.current = false;
    anyEventRef.current = false;
    if (mountedRef.current) setStreaming(null);
  }, [clearFlush]);

  const silentRefresh = useCallback(async (skipIfBusy = false): Promise<ChatDetail | null> => {
    try {
      const detail = await chatApi.get(chatId);
      if (!mountedRef.current) return detail;
      // A new send/generation may have started while this refresh was in flight; never overwrite it.
      if (skipIfBusy && busyRef.current) return detail;
      setMessages(detail.messages);
      setChat((prev) => ({ ...(prev ?? detail), ...detail }));
      return detail;
    } catch {
      return null;
    }
  }, [chatId]);

  const refreshAfterInterrupt = useCallback(async () => {
    for (let attempt = 0; attempt < 7; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 280 : 220));
      if (!mountedRef.current || busyRef.current) return;
      const detail = await silentRefresh(true);
      if (!detail) continue;
      if (busyRef.current) return;
      const last = detail.messages[detail.messages.length - 1];
      if (last && last.role === 'assistant' && ['stopped', 'complete', 'error'].includes(last.status)) return;
    }
  }, [silentRefresh]);

  const requestStop = useCallback(async () => {
    if (stoppingRef.current || !taskIdRef.current) return;
    stoppingRef.current = true;
    let gid = genIdRef.current;
    // The generation event is the first SSE frame; give it a brief moment before aborting
    // so the backend still receives the stop signal even on very fast taps.
    for (let i = 0; i < 6 && !gid; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      gid = genIdRef.current;
    }
    if (gid) {
      try {
        await chatApi.stop(gid);
      } catch {
        // Aborting locally still stops the stream; the backend cleans up.
      }
    }
    abortRef.current?.abort();
  }, []);
  requestStopRef.current = () => {
    void requestStop();
  };

  // Initial load: chat detail, model configs, and any pending send handed over by New Chat.
  const loadInitial = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const detail = await chatApi.get(chatId);
      if (!mountedRef.current) return;
      setChat(detail);
      setMessages(detail.messages);
      // Keep a pending handoff queued in the module store when this attempt fails,
      // so Retry can still pick it up instead of silently losing the first message.
      const handoff = takePendingSend(chatId);
      pendingRef.current = handoff;
      await loadModels(handoff?.configId ?? detail.model_config_id ?? null);
      if (!mountedRef.current) return;
      setLoading(false);
    } catch (err) {
      if (!mountedRef.current) return;
      setLoadError(
        err instanceof ApiError && err.status === 404 ? t('chat.chatNotFound') : describeError(err, t),
      );
      setLoading(false);
    }
  }, [chatId, loadModels, t]);

  useEffect(() => {
    void loadInitial();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  // Auto-scroll while the conversation grows.
  useEffect(() => {
    if (!atBottomRef.current) return;
    const timer = setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 60);
    return () => clearTimeout(timer);
  }, [messages, streaming?.content, streaming?.stage, streaming?.images.length]);

  const runGeneration = useCallback(
    async (
      mode: GenerationMode,
      config: AIConfig,
      options: ChatSendOptions,
      title: string,
      trigger: (cb: { signal: AbortSignal; onEvent: (evt: SSEEvent) => void }) => Promise<void>,
    ) => {
      if (busyRef.current) return;
      busyRef.current = true;
      stoppingRef.current = false;
      anyEventRef.current = false;
      const abort = new AbortController();
      abortRef.current = abort;
      genIdRef.current = null;
      const taskId = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      taskIdRef.current = taskId;
      const initial: StreamingState = {
        taskId,
        content: '',
        stage: 'thinking',
        detail: null,
        sources: [],
        images: [],
        isRegenerate: mode.kind === 'regenerate',
        targetId: mode.kind === 'regenerate' ? mode.targetId : null,
        modelName: config.name,
      };
      streamRef.current = initial;
      setStreaming({ ...initial });
      startTask({
        id: taskId,
        kind: 'chat',
        title,
        stage: 'thinking',
        stoppable: true,
        stop: () => {
          requestStopRef.current();
        },
      });

      let sawDone = false;
      let finalErrorCode: string | null = null;
      let finished = false;
      const finish = (status: 'done' | 'failed' | 'stopped', code?: string | null) => {
        if (finished) return;
        finished = true;
        finishTask(taskId, status, code ?? null);
      };

      const onEvent = (evt: SSEEvent) => {
        const { event, data } = evt;
        if (event === 'generation') {
          anyEventRef.current = true;
          genIdRef.current = data?.id ?? null;
          return;
        }
        if (event === 'activity') {
          anyEventRef.current = true;
          const cur = streamRef.current;
          if (!cur) return;
          cur.stage = (data?.stage as ActivityStage) || 'thinking';
          cur.detail = data?.detail ?? null;
          setStreaming({ ...cur });
          updateTask(taskId, { stage: cur.stage, detail: cur.detail });
          return;
        }
        if (event === 'delta') {
          anyEventRef.current = true;
          const cur = streamRef.current;
          if (!cur) return;
          const text = typeof data?.text === 'string' ? data.text : '';
          if (!text) return;
          cur.content += text;
          if (!flushTimerRef.current) {
            flushTimerRef.current = setTimeout(() => {
              flushTimerRef.current = null;
              const latest = streamRef.current;
              if (latest && mountedRef.current) setStreaming({ ...latest });
            }, 40);
          }
          return;
        }
        if (event === 'sources') {
          const cur = streamRef.current;
          if (cur) {
            cur.sources = Array.isArray(data?.sources) ? data.sources : [];
            setStreaming({ ...cur });
          }
          return;
        }
        if (event === 'image') {
          const cur = streamRef.current;
          if (cur && data) {
            cur.images = [...cur.images, data as StoredFile];
            setStreaming({ ...cur });
          }
          return;
        }
        if (event === 'error') {
          finalErrorCode = data?.code || 'provider_error';
          return;
        }
        if (event === 'done') {
          sawDone = true;
          const finalMessage = data?.message as Message | undefined;
          const finalChat = data?.chat as Chat | undefined;
          clearFlush();
          if (finalMessage) {
            setMessages((prev) => {
              const idx = prev.findIndex((m) => m.id === finalMessage.id);
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = finalMessage;
                return next;
              }
              return [...prev, finalMessage];
            });
          }
          if (finalChat) {
            setChat((prev) => ({ ...(prev ?? (finalChat as ChatDetail)), ...finalChat, messages: prev?.messages ?? [] }));
          }
          const status: 'done' | 'failed' | 'stopped' =
            finalMessage?.status === 'complete' ? 'done' : finalMessage?.status === 'stopped' ? 'stopped' : 'failed';
          finish(status, finalMessage?.error_text ?? null);
          if (finalMessage?.status === 'error') {
            const code = finalMessage.error_text || finalErrorCode;
            showToast(describeCode(code, t, 'chat.errorMessage'), 'danger');
          }
        }
      };

      try {
        await trigger({ signal: abort.signal, onEvent });
        if (!sawDone && streamRef.current) {
          finish('failed', finalErrorCode);
          if (finalErrorCode) {
            showToast(describeCode(finalErrorCode, t, 'chat.errorStream'), 'danger');
          } else {
            setComposerError(t('chat.errorStream'));
          }
          cleanupStream();
          if (anyEventRef.current) await refreshAfterInterrupt();
        } else if (sawDone) {
          cleanupStream();
        }
      } catch (err) {
        if (sawDone) {
          cleanupStream();
          return;
        }
        const wasStopping = stoppingRef.current || isAbortError(err);
        if (wasStopping) {
          finish('stopped');
          cleanupStream();
          await refreshAfterInterrupt();
        } else {
          finish('failed', err instanceof ApiError ? err.code : 'stream_failed');
          const hadEvents = anyEventRef.current;
          cleanupStream();
          const message = describeError(err, t, mode.kind === 'regenerate' ? 'chat.errorStream' : 'errors.generic');
          if (!hadEvents) {
            if (mode.kind === 'send') {
              setMessages((prev) => prev.filter((m) => m.id !== mode.localUserId));
              setInput(mode.rollback.content);
              setPending(mode.rollback.attachments);
              setComposerError(message);
            } else {
              setComposerError(message);
              await silentRefresh();
            }
          } else {
            setComposerError(message);
            await refreshAfterInterrupt();
          }
        }
      }
    },
    [cleanupStream, clearFlush, finishTask, refreshAfterInterrupt, showToast, silentRefresh, startTask, t, updateTask],
  );

  const beginSend = useCallback(
    (
      contentRaw: string,
      attachments: AttachmentRef[],
      config: AIConfig,
      options: ChatSendOptions,
    ) => {
      const content = contentRaw.trim();
      const localId = `local-${Date.now()}`;
      const optimistic: Message = {
        id: localId,
        chat_id: chatId,
        role: 'user',
        content,
        status: 'complete',
        model_config_id: config.id,
        model_name: config.name,
        attachments,
        sources: [],
        images: [],
        error_text: null,
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimistic]);
      const title =
        (options.generate_image ? `${t('chat.imageTitle')}: ${content}` : content).slice(0, 56) ||
        attachments[0]?.original_name ||
        t('activity.taskChat');
      void runGeneration(
        { kind: 'send', localUserId: localId, rollback: { content, attachments } },
        config,
        options,
        title,
        (cb) =>
          chatApi.send(
            chatId,
            {
              content,
              config_id: config.id,
              attachment_ids: attachments.map((a) => a.file_id),
              options,
            },
            cb,
          ),
      );
    },
    [chatId, runGeneration, t],
  );

  // Fire a send handed over from New Chat once model configs are ready.
  useEffect(() => {
    if (loading || models.loading) return;
    const handoff = pendingRef.current;
    if (!handoff) return;
    const cfg = modelConfigs.find((c) => c.id === handoff.configId) || selectedConfig;
    if (!cfg) {
      if (models.error) {
        // Transient failure loading models: keep the handoff so Retry in the model sheet can still send it.
        setComposerError(models.error);
        return;
      }
      pendingRef.current = null;
      setComposerError(t('chat.errorNoConfig'));
      return;
    }
    pendingRef.current = null;
    if (selectedId !== cfg.id) selectModel(cfg.id);
    beginSend(handoff.content, handoff.attachments, cfg, handoff.options);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, models.loading, models.error, modelConfigs, selectedConfig, selectedId]);

  const handlePicked = async (files: PickedFile[], kind: 'image' | 'document') => {
    if (pending.length + files.length > 6) {
      showToast(t('attachments.limitReached'), 'danger');
      return;
    }
    setUploading(true);
    for (const file of files) {
      const allowedExts = kind === 'image' ? IMAGE_EXTENSIONS : DOCUMENT_EXTENSIONS;
      if (!isAllowed(file.name, allowedExts)) {
        showToast(t('attachments.unsupported'), 'danger');
        continue;
      }
      if (file.size && file.size > MAX_UPLOAD_BYTES) {
        showToast(t('attachments.tooLarge', { size: formatBytes(MAX_UPLOAD_BYTES) }), 'danger');
        continue;
      }
      const taskId = `upload-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      startTask({ id: taskId, kind: 'upload', title: file.name, stage: 'working' });
      try {
        const stored = await uploadPickedFile(file, 'attachment');
        setPending((prev) => [
          ...prev,
          {
            file_id: stored.id,
            original_name: stored.original_name,
            mime_type: stored.mime_type,
            size_bytes: stored.size_bytes,
            kind,
            content_url: resolveUrl(stored.content_url),
          },
        ]);
        finishTask(taskId, 'done');
      } catch (err) {
        finishTask(taskId, 'failed', 'upload_failed');
        showToast(describeError(err, t, 'attachments.uploadFailed'), 'danger');
      }
    }
    setUploading(false);
  };

  const handleSend = () => {
    if (busyRef.current || uploading) return;
    const content = input.trim();
    const cfg = selectedConfig;
    if (!cfg) {
      setPickerOpen(true);
      setComposerError(t('chat.errorNoConfig'));
      return;
    }
    if (!content && pending.length === 0) {
      setComposerError(t('chat.errorEmpty'));
      return;
    }
    const options: ChatSendOptions = { web_search: webSearch && !imageMode, generate_image: imageMode };
    if (options.generate_image && !content) {
      setComposerError(t('chat.errorImagePrompt'));
      return;
    }
    setComposerError(null);
    const attachments = pending;
    setInput('');
    setPending([]);
    beginSend(content, attachments, cfg, options);
  };

  const handleSelectModel = (cfg: AIConfig) => {
    selectModel(cfg.id);
    if (webSearch && !cfg.capabilities.includes('web_search')) setWebSearch(false);
    if (imageMode && (!cfg.capabilities.includes('image_generation') || cfg.provider === 'anthropic')) setImageMode(false);
  };

  const confirmRegenerate = () => {
    const target = confirmTarget;
    setConfirmTarget(null);
    if (!target || busyRef.current) return;
    const cfg = selectedConfig;
    if (!cfg) {
      setPickerOpen(true);
      setComposerError(t('chat.errorNoConfig'));
      return;
    }
    const options: ChatSendOptions = { web_search: webSearch && !imageMode, generate_image: imageMode };
    if (options.generate_image && !(messages.find((m) => m.role === 'user')?.content || '').trim()) {
      // Let the backend validate; it returns a clear image_prompt_required error.
    }
    setComposerError(null);
    setMessages((prev) => prev.filter((m) => m.id !== target.id));
    const question = [...messages].reverse().find((m) => m.role === 'user')?.content || t('activity.taskChat');
    void runGeneration(
      { kind: 'regenerate', targetId: target.id },
      cfg,
      options,
      `${t('chat.regenerate')}: ${question.slice(0, 40)}`,
      (cb) => chatApi.regenerate(chatId, { message_id: target.id, config_id: cfg.id, options }, cb),
    );
  };

  const lastAssistantId = (() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === 'assistant') return messages[i].id;
    }
    return null;
  })();

  const streamStageLabel = streaming ? t(`activity.stages.${streaming.stage}`) : '';
  const streamStageDetail = (() => {
    if (!streaming) return null;
    if (streaming.detail?.current && streaming.detail?.total) {
      return t('activity.detailReading', { current: streaming.detail.current, total: streaming.detail.total });
    }
    if (streaming.detail?.label) return streaming.detail.label;
    if (streaming.stage === 'generating_image') return t('activity.stageImage');
    if (streaming.stage === 'searching') return t('activity.detailSearching');
    if (streaming.stage === 'processing') return t('activity.detailMapping');
    if (streaming.stage === 'writing') return t('activity.detailWriting');
    return null;
  })();

  const streamingMessage: Message | null = streaming
    ? {
        id: 'streaming-temp',
        chat_id: chatId,
        role: 'assistant',
        content: streaming.content,
        status: 'complete',
        model_config_id: selectedConfig?.id ?? null,
        model_name: streaming.modelName,
        attachments: [],
        sources: streaming.sources,
        images: streaming.images,
        error_text: null,
        created_at: new Date().toISOString(),
      }
    : null;

  const header = (
    <PageHeader
      compact
      onBack={() => {
        if (router.canGoBack()) router.back();
        else router.replace('/chat');
      }}
      title={chat?.title || (loading ? t('chat.loadingChat') : t('chat.untitled'))}
      right={<ActivityButton compact />}
    />
  );

  if (loading) {
    return (
      <Screen topInset testID="chat-conversation-screen">
        {header}
        <View style={{ paddingHorizontal: 16, gap: 16, paddingTop: 12 }}>
          <View style={{ alignItems: 'flex-end' }}>
            <Skeleton width="62%" height={44} radius={14} />
          </View>
          <View style={{ gap: 8 }}>
            <Skeleton width={28} height={28} radius={10} />
            <Skeleton width="92%" height={14} />
            <Skeleton width="84%" height={14} />
            <Skeleton width="66%" height={14} />
          </View>
        </View>
      </Screen>
    );
  }

  if (loadError) {
    return (
      <Screen topInset testID="chat-conversation-screen">
        {header}
        <EmptyState
          icon="cloud-offline-outline"
          title={t('common.error')}
          body={loadError}
          action={
            <Button
              label={t('common.retry')}
              icon="refresh-outline"
              onPress={() => void loadInitial()}
              fullWidth
            />
          }
        />
      </Screen>
    );
  }

  return (
    <Screen topInset testID="chat-conversation-screen">
      {header}
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior="padding"
        keyboardVerticalOffset={0}
      >
        <ScrollView
          ref={scrollRef}
          style={{ flex: 1 }}
          contentContainerStyle={styles.messages}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          onScroll={(e) => {
            const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
            atBottomRef.current = layoutMeasurement.height + contentOffset.y >= contentSize.height - 90;
          }}
          scrollEventThrottle={80}
          onContentSizeChange={() => {
            if (atBottomRef.current) scrollRef.current?.scrollToEnd({ animated: false });
          }}
        >
          {messages.length === 0 && !streamingMessage ? (
            <EmptyState
              icon="chatbubbles-outline"
              title={aiName}
              body={t('chat.newSubtitle')}
              compact
              style={{ paddingTop: 48 }}
            />
          ) : null}
          {messages.map((msg) => (
            <MessageBubble
              key={msg.id}
              message={msg}
              aiName={aiName}
              userAvatar={user?.avatar_url}
              canRegenerate={
                msg.role === 'assistant' && msg.id === lastAssistantId && !busyRef.current && !streaming
              }
              onRegenerate={() => setConfirmTarget(msg)}
              regenerating={!!streaming}
            />
          ))}
          {streamingMessage ? (
            <MessageBubble
              message={streamingMessage}
              aiName={aiName}
              streaming
              streamLabel={streamStageLabel}
              streamDetail={streamStageDetail}
            />
          ) : null}
        </ScrollView>

        {composerError ? (
          <View style={styles.errorBanner} testID="composer-error">
            <Ionicons name="alert-circle-outline" size={15} color={colors.danger} />
            <AppText variant="small" color={colors.danger} style={{ flex: 1 }}>
              {composerError}
            </AppText>
            <Ionicons
              name="close"
              size={16}
              color={colors.danger}
              onPress={() => setComposerError(null)}
              suppressHighlighting
            />
          </View>
        ) : null}

        <ChatComposer
          value={input}
          onChangeText={(text) => {
            setInput(text);
            if (composerError) setComposerError(null);
          }}
          onSend={handleSend}
          onStop={() => void requestStop()}
          onAttach={() => setAttachOpen(true)}
          onOpenModels={() => setPickerOpen(true)}
          onRemoveAttachment={(fileId) => setPending((prev) => prev.filter((p) => p.file_id !== fileId))}
          generating={!!streaming}
          uploading={uploading}
          pending={pending}
          selectedConfig={selectedConfig}
          webSearch={webSearch}
          imageMode={imageMode}
          onToggleWebSearch={() => {
            if (!selectedConfig?.capabilities.includes('web_search')) return;
            setWebSearch((v) => !v);
            setImageMode(false);
          }}
          onToggleImage={() => {
            if (!selectedConfig?.capabilities.includes('image_generation') || selectedConfig.provider === 'anthropic') return;
            setImageMode((v) => !v);
            setWebSearch(false);
          }}
          aiName={aiName}
          canSend={!!(input.trim() || pending.length) && !uploading && !streaming}
          bottomInset={keyboardVisible ? 0 : insets.bottom}
        />
      </KeyboardAvoidingView>

      <ModelPickerSheet
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        configs={modelConfigs}
        loading={models.loading}
        error={models.error}
        selectedId={selectedId}
        onSelect={handleSelectModel}
        onRetry={() => void loadModels(selectedId)}
      />
      <AttachmentPickerSheet
        visible={attachOpen}
        onClose={() => setAttachOpen(false)}
        onPicked={(files, kind) => void handlePicked(files, kind)}
      />
      <ConfirmDialog
        visible={!!confirmTarget}
        tone="primary"
        icon="refresh-outline"
        title={t('chat.regenerateConfirmTitle')}
        body={t('chat.regenerateConfirmBody')}
        confirmLabel={t('chat.regenerate')}
        cancelLabel={t('common.cancel')}
        onCancel={() => setConfirmTarget(null)}
        onConfirm={confirmRegenerate}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  messages: {
    paddingTop: 8,
    paddingBottom: 12,
    gap: 16,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    marginHorizontal: 12,
    marginBottom: 2,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radii.sm,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
  },
});
