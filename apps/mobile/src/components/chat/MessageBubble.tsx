import { meaningfulImageName } from '@/lib/chat-vision';
import { ImageAttachmentPreview } from './ImageAttachmentPreview';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import React, { useEffect, useRef, useState } from 'react';
import {
  Image,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';

import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { ActivityStatus } from '@/components/ui/Shimmer';
import { AppText } from '@/components/ui/AppText';
import { AssistantAvatar, Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { useI18n } from '@/i18n';
import { resolveUrl } from '@/lib/api';
import { describeCode } from '@/lib/errors';
import { formatClock, formatRelative, hostnameOf } from '@/lib/format';
import { colors, fonts, radii, shadows } from '@/theme';
import type { Message, Source } from '@/types/api';

function SourceCard({ source, index }: { source: Source; index: number }) {
  const open = () => {
    if (/^https?:\/\//i.test(source.url)) void Linking.openURL(source.url).catch(() => undefined);
  };
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={source.title}
      onPress={open}
      style={({ pressed }) => [styles.sourceCard, pressed && { opacity: 0.8 }]}
    >
      <View style={styles.sourceIndex}>
        <AppText style={{ fontFamily: fonts.monoBold, fontSize: 9.5, color: colors.primaryGlow }}>
          {String(index + 1).padStart(2, '0')}
        </AppText>
      </View>
      <View style={{ flex: 1 }}>
        <AppText variant="smallMedium" numberOfLines={2} style={{ fontSize: 12.5 }}>
          {source.title}
        </AppText>
        <AppText variant="mono" color={colors.primaryGlow} numberOfLines={1} style={{ fontSize: 10.5, marginTop: 2 }}>
          {hostnameOf(source.url)}
        </AppText>
        {source.snippet ? (
          <AppText variant="small" color={colors.textSecondary} numberOfLines={2} style={{ fontSize: 11.5, marginTop: 2 }}>
            {source.snippet}
          </AppText>
        ) : null}
      </View>
      <Ionicons name="arrow-up-outline" size={13} color={colors.textSecondary} style={{ transform: [{ rotate: '45deg' }] }} />
    </Pressable>
  );
}

export function MessageBubble({
  message,
  aiName,
  userAvatar,
  onRegenerate,
  canRegenerate = false,
  regenerating = false,
  streaming = false,
  streamLabel,
  streamDetail,
}: {
  message: Message;
  aiName: string;
  userAvatar?: string | null;
  onRegenerate?: () => void;
  canRegenerate?: boolean;
  regenerating?: boolean;
  streaming?: boolean;
  streamLabel?: string;
  streamDetail?: string | null;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const copy = async () => {
    if (!message.content) return;
    await Clipboard.setStringAsync(message.content);
    if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => undefined);
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  };

  if (message.role === 'user') {
    const attachments = message.attachments || [];
    const images = attachments.filter((a) => a.kind === 'image');
    const docs = attachments.filter((a) => a.kind !== 'image');
    return (
      <View style={styles.userWrap} testID="message-user">
        <View style={styles.userBubble}>
          {images.length > 0 ? (
            <View style={styles.userImages}>
              {images.map((img, index) => (
                <ImageAttachmentPreview key={img.file_id} uri={resolveUrl(img.content_url)}
                  title={meaningfulImageName(img.original_name) || t('attachments.imageNumber',{number:index+1})}
                  imageStyle={styles.userImage} />
              ))}
            </View>
          ) : null}
          {docs.length > 0 ? (
            <View style={styles.userDocs}>
              {docs.map((doc) => (
                <View key={doc.file_id} style={styles.userDocChip}>
                  <Ionicons name="document-text-outline" size={14} color={colors.primaryGlow} />
                  <AppText variant="small" numberOfLines={1} style={{ flexShrink: 1, fontSize: 12 }}>
                    {doc.original_name}
                  </AppText>
                </View>
              ))}
            </View>
          ) : null}
          {message.content ? (
            <AppText style={{ color: colors.text, fontFamily: fonts.regular, fontSize: 14.5, lineHeight: 21 }}>
              {message.content}
            </AppText>
          ) : null}
        </View>
        <AppText variant="small" color={colors.textSecondary} style={styles.time}>
          {formatClock(message.created_at)}
        </AppText>
      </View>
    );
  }

  const errorLabel = message.status === 'error' ? describeCode(message.error_text, t, 'chat.errorMessage') : null;
  const hasBody = !!message.content.trim();

  return (
    <View style={styles.assistantWrap} testID="message-assistant">
      <View style={styles.assistantHeader}>
        <AssistantAvatar size={26} />
        <View style={{ flex: 1 }}>
          <AppText variant="smallMedium" style={{ fontSize: 13 }}>
            {aiName}
          </AppText>
          {message.model_name ? (
            <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5, marginTop: 0 }} numberOfLines={1}>
              {message.model_name}
            </AppText>
          ) : null}
        </View>
        {message.status === 'stopped' ? (
          <Badge label={t('chat.stopped')} tone="neutral" icon="stop-circle-outline" compact />
        ) : null}
        {hasBody && !streaming ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copied ? t('common.copied') : t('chat.copyMessage')}
            onPress={() => void copy()}
            hitSlop={8}
            style={({ pressed }) => [styles.iconAction, pressed && { opacity: 0.7 }]}
          >
            <Ionicons
              name={copied ? 'checkmark' : 'copy-outline'}
              size={15}
              color={copied ? colors.success : colors.textSecondary}
            />
          </Pressable>
        ) : null}
      </View>

      <View style={styles.assistantBody}>
        {hasBody ? <MarkdownRenderer content={message.content} /> : null}

        {streaming ? (
          <View style={[styles.streamBox, hasBody && { marginTop: 6 }]}>
            <ActivityStatus
              label={streamLabel || t('chat.thinkingStream')}
              detail={streamDetail}
              compact={hasBody}
            />
          </View>
        ) : null}

        {message.vision_route?.mode === 'auxiliary' ? (
          <AppText variant="small" color={colors.textSecondary}>
            {t('chat.auxiliaryUsed', { model: message.vision_route.model.split('/').at(-1) || message.vision_route.model })}
          </AppText>
        ) : null}

        {message.fallback_route?.provider === 'workers_ai' ? (
          <AppText variant="small" color={colors.textSecondary}>{t('chat.textFallbackUsed')}</AppText>
        ) : null}

        {errorLabel ? (
          <View style={[styles.errorBox, hasBody && { marginTop: 10 }]}>
            <Ionicons name="alert-circle-outline" size={17} color={colors.danger} />
            <AppText variant="small" color={colors.danger} style={{ flex: 1 }}>
              {errorLabel}
            </AppText>
          </View>
        ) : null}

        {(message.images || []).length > 0 ? (
          <View style={{ marginTop: 8, gap: 6 }}>
            <View style={styles.sectionLabelRow}>
              <Ionicons name="image-outline" size={14} color={colors.primaryGlow} />
              <AppText variant="eyebrow" color={colors.textSecondary}>
                {t('chat.imageTitle')}
              </AppText>
            </View>
            {message.images.map((img) => {
              const uri = resolveUrl(img.content_url);
              return (
                <Pressable
                  key={img.id}
                  accessibilityRole="imagebutton"
                  accessibilityLabel={img.original_name}
                  onPress={() => void Linking.openURL(uri).catch(() => undefined)}
                  style={({ pressed }) => [styles.generatedImageWrap, pressed && { opacity: 0.9 }]}
                >
                  <Image source={{ uri }} style={styles.generatedImage} resizeMode="cover" />
                  <View style={styles.imageMeta}>
                    <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10.5 }} numberOfLines={1}>
                      {img.original_name}
                    </AppText>
                    <Ionicons name="expand-outline" size={14} color={colors.textSecondary} />
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {(message.sources || []).length > 0 ? (
          <View style={{ marginTop: 10, gap: 6 }}>
            <View style={styles.sectionLabelRow}>
              <Ionicons name="link-outline" size={14} color={colors.primaryGlow} />
              <AppText variant="eyebrow" color={colors.textSecondary}>
                {t('chat.sourcesCount', { count: message.sources.length }).toUpperCase()}
              </AppText>
            </View>
            {message.sources.map((source, index) => (
              <SourceCard key={`${source.url}-${index}`} source={source} index={index} />
            ))}
          </View>
        ) : null}
      </View>

      {!streaming ? (
        <View style={styles.footerRow}>
          <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 11, opacity: 0.75 }}>
            {formatRelative(message.created_at, t)}
          </AppText>
          <View style={{ flex: 1 }} />
          {canRegenerate && onRegenerate ? (
            <Pressable
              testID="regenerate-button"
              accessibilityRole="button"
              accessibilityLabel={t('chat.regenerate')}
              disabled={regenerating}
              onPress={onRegenerate}
              style={({ pressed }) => [styles.regenerateBtn, pressed && { opacity: 0.7 }]}
            >
              <Ionicons name="refresh-outline" size={13} color={colors.primaryGlow} />
              <AppText style={{ color: colors.primaryGlow, fontFamily: fonts.medium, fontSize: 12 }}>
                {t('chat.regenerate')}
              </AppText>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** User message bubble used for optimistic display and streaming state. */
export function UserBubble({
  content,
  attachments = [],
  avatarUrl,
}: {
  content: string;
  attachments?: Message['attachments'];
  avatarUrl?: string | null;
}) {
  const { t } = useI18n();
  const images = attachments.filter((a) => a.kind === 'image');
  const docs = attachments.filter((a) => a.kind !== 'image');
  return (
    <View style={styles.userWrap} testID="message-user">
      <View style={styles.userBubble}>
        {images.length > 0 ? (
          <View style={styles.userImages}>
            {images.map((img, index) => (
              <ImageAttachmentPreview key={img.file_id} uri={resolveUrl(img.content_url)}
                title={meaningfulImageName(img.original_name) || t('attachments.imageNumber',{number:index+1})}
                imageStyle={styles.userImage} />
            ))}
          </View>
        ) : null}
        {docs.length > 0 ? (
          <View style={styles.userDocs}>
            {docs.map((doc) => (
              <View key={doc.file_id} style={styles.userDocChip}>
                <Ionicons name="document-text-outline" size={14} color={colors.primaryGlow} />
                <AppText variant="small" numberOfLines={1} style={{ flexShrink: 1, fontSize: 12 }}>
                  {doc.original_name}
                </AppText>
              </View>
            ))}
          </View>
        ) : null}
        {content ? <AppText style={{ fontSize: 15, lineHeight: 22 }}>{content}</AppText> : null}
      </View>
      <AppText variant="small" color={colors.textSecondary} style={styles.time}>
        {t('chat.you')} · {t('common.justNow')}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  userWrap: {
    alignItems: 'flex-end',
    paddingHorizontal: 14,
    gap: 4,
  },
  userBubble: {
    maxWidth: '88%',
    backgroundColor: 'rgba(139, 92, 246, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(139, 92, 246, 0.36)',
    borderRadius: radii.md,
    borderBottomRightRadius: 5,
    paddingHorizontal: 9,
    paddingVertical: 6,
    gap: 6,
  },
  userImages: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  userImage: {
    width: 94,
    height: 94,
    borderRadius: radii.md,
    backgroundColor: colors.elevated,
  },
  userDocs: {
    gap: 6,
  },
  userDocChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surfaceGlass,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.xs,
    paddingHorizontal: 7,
    paddingVertical: 4,
  },
  time: {
    fontSize: 9.5,
    lineHeight: 13,
    opacity: 0.8,
  },
  assistantWrap: {
    paddingHorizontal: 14,
  },
  assistantHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 6,
  },
  iconAction: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  assistantBody: {
    minWidth: 0,
    maxWidth: '100%',
  },
  streamBox: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.sm,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    padding: 9,
    borderRadius: radii.sm,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
  },
  sectionLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sourceCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.sm,
    padding: 8,
  },
  sourceIndex: {
    width: 23,
    height: 23,
    borderRadius: radii.xs,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  generatedImageWrap: {
    borderRadius: radii.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    maxWidth: 290,
  },
  generatedImage: {
    width: '100%',
    aspectRatio: 1,
    backgroundColor: colors.elevated,
  },
  imageMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 9,
    paddingVertical: 6,
    gap: 8,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 7,
    marginLeft: 34,
    minHeight: 24,
  },
  regenerateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    height: 26,
    borderRadius: radii.pill,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
});
