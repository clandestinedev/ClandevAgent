import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';

import { ChatComposer } from '@/components/chat/ChatComposer';
import { AttachmentPickerSheet } from '@/components/sheets/AttachmentPickerSheet';
import { ModelPickerSheet } from '@/components/sheets/ModelPickerSheet';
import { ActivityButton } from '@/components/ui/ActivityButton';
import { AppText } from '@/components/ui/AppText';
import { Button, IconButton } from '@/components/ui/Button';
import { ClandevMark } from '@/components/ui/Logo';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { useModelConfigs } from '@/hooks/useModelConfigs';
import { useI18n } from '@/i18n';
import { chatApi, resolveUrl } from '@/lib/api';
import { describeError } from '@/lib/errors';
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
import { setPendingSend } from '@/store/pendingSend';
import { useToast } from '@/store/toast';
import { colors, fonts, radii, shadows } from '@/theme';
import type { AttachmentRef, AIConfig } from '@/types/api';

export default function NewChatScreen() {
  const { t } = useI18n();
  const { user } = useAuth();
  const router = useRouter();
  const { showToast } = useToast();
  const models = useModelConfigs();
  const { startTask, finishTask } = useActivity();

  const [input, setInput] = useState('');
  const [pending, setPending] = useState<AttachmentRef[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [webSearch, setWebSearch] = useState(false);
  const [imageMode, setImageMode] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);

  useFocusEffect(
    useCallback(() => {
      void models.load();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  const aiName = (user?.ai_nickname || '').trim() || 'Clandev';
  const firstName =
    (user?.nickname || user?.name || '').trim().split(/\s+/)[0] || (user?.locale === 'en' ? 'there' : 'kamu');
  const greeting = user?.nickname
    ? t('chat.greeting', { name: firstName })
    : user?.name
      ? t('chat.welcomeBack', { name: firstName })
      : t('chat.greetingAnonymous');

  const handlePicked = async (files: PickedFile[], kind: 'image' | 'document') => {
    if (pending.length + files.length > 6) {
      showToast(t('attachments.limitReached'), 'danger');
      return;
    }
    setUploading(true);
    setComposerError(null);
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

  const handleSelectModel = (cfg: AIConfig) => {
    models.select(cfg.id);
    if (webSearch && !cfg.capabilities.includes('web_search')) setWebSearch(false);
    if (imageMode && (!cfg.capabilities.includes('image_generation') || cfg.provider === 'anthropic')) setImageMode(false);
  };

  const handleSend = async () => {
    if (sendingRef.current || uploading) return;
    const content = input.trim();
    if (!models.selectedConfig) {
      setPickerOpen(true);
      setComposerError(t('chat.errorNoConfig'));
      return;
    }
    if (!content && pending.length === 0) {
      setComposerError(t('chat.errorEmpty'));
      return;
    }
    if (imageMode && !content) {
      setComposerError(t('chat.errorImagePrompt'));
      return;
    }
    setComposerError(null);
    sendingRef.current = true;
    setSending(true);
    try {
      const chat = await chatApi.create();
      setPendingSend({
        chatId: chat.id,
        content,
        configId: models.selectedConfig.id,
        attachments: pending,
        options: { web_search: webSearch && !imageMode, generate_image: imageMode },
      });
      setInput('');
      setPending([]);
      setImageMode(false);
      setWebSearch(false);
      router.push(`/chat/${chat.id}`);
    } catch (err) {
      setComposerError(describeError(err, t));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <Screen topInset testID="new-chat-screen">
      <PageHeader
        compact
        eyebrow={t('chat.eyebrow')}
        title={t('tabs.chat')}
        right={
          <>
            <ActivityButton compact />
            <IconButton
              testID="open-history-button"
              icon="time-outline"
              size={34}
              accessibilityLabel={t('chat.history')}
              onPress={() => router.push('/history')}
            />
          </>
        }
      />

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={0}>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.hero}>
            <View style={[styles.markTile, shadows.glow]}>
              <ClandevMark size={28} color={colors.text} strokeWidth={1.1} />
              <View style={styles.markSpark} />
            </View>
            <AppText variant="h1" align="center" style={{ marginTop: 13 }}>
              {greeting}
            </AppText>
            <AppText variant="small" color={colors.textSecondary} align="center" style={{ marginTop: 4, fontSize: 13 }}>
              {t('chat.newSubtitle')}
            </AppText>
          </View>

          {!models.loading && models.configs.length === 0 ? (
            <View style={styles.setupCard}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
                <View style={styles.setupIcon}>
                  <Ionicons name="hardware-chip-outline" size={17} color={colors.primaryGlow} />
                </View>
                <View style={{ flex: 1 }}>
                  <AppText variant="smallMedium">{t('chat.errorNoConfig')}</AppText>
                  <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 1, fontSize: 12 }}>
                    {t('chat.errorNoConfigBody')}
                  </AppText>
                </View>
              </View>
              <Button
                label={t('chat.addCustomAi')}
                icon="add"
                size="sm"
                variant="soft"
                onPress={() => router.push('/settings/custom-ai/edit')}
                style={{ marginTop: 9 }}
                fullWidth
              />
            </View>
          ) : null}
        </ScrollView>

        {composerError ? (
          <View style={styles.errorBanner} testID="composer-error">
            <Ionicons name="alert-circle-outline" size={14} color={colors.danger} />
            <AppText variant="small" color={colors.danger} style={{ flex: 1, fontSize: 12 }}>
              {composerError}
            </AppText>
          </View>
        ) : null}

        <ChatComposer
          value={input}
          onChangeText={(text) => {
            setInput(text);
            if (composerError) setComposerError(null);
          }}
          onSend={() => void handleSend()}
          onStop={() => undefined}
          onAttach={() => setAttachOpen(true)}
          onOpenModels={() => setPickerOpen(true)}
          onRemoveAttachment={(fileId) => setPending((prev) => prev.filter((p) => p.file_id !== fileId))}
          generating={false}
          uploading={uploading || sending}
          pending={pending}
          selectedConfig={models.selectedConfig}
          webSearch={webSearch}
          imageMode={imageMode}
          onToggleWebSearch={() => {
            if (!models.selectedConfig?.capabilities.includes('web_search')) return;
            setWebSearch((v) => !v);
            setImageMode(false);
          }}
          onToggleImage={() => {
            const cfg = models.selectedConfig;
            if (!cfg?.capabilities.includes('image_generation') || cfg.provider === 'anthropic') return;
            setImageMode((v) => !v);
            setWebSearch(false);
          }}
          aiName={aiName}
          canSend={!!(input.trim() || pending.length) && !uploading && !sending}
        />
      </KeyboardAvoidingView>

      <ModelPickerSheet
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        configs={models.configs}
        loading={models.loading}
        error={models.error}
        selectedId={models.selectedId}
        onSelect={handleSelectModel}
        onRetry={() => void models.load()}
      />
      <AttachmentPickerSheet
        visible={attachOpen}
        onClose={() => setAttachOpen(false)}
        onPicked={(files, kind) => void handlePicked(files, kind)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 16,
  },
  hero: {
    alignItems: 'center',
    paddingBottom: 12,
  },
  markTile: {
    width: 50,
    height: 50,
    borderRadius: 16,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  markSpark: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.primaryGlow,
  },
  setupCard: {
    marginTop: 14,
    padding: 12,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    backgroundColor: colors.surface,
  },
  setupIcon: {
    width: 32,
    height: 32,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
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
