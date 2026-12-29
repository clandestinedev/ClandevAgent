import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { ImageAttachmentPreview } from './ImageAttachmentPreview';
import { attachmentIssue, imageRoute, meaningfulImageName } from '@/lib/chat-vision';
import { AppText } from '@/components/ui/AppText';
import { formatBytes } from '@/lib/format';
import type { Transfer } from '@/hooks/useAttachments';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { useI18n } from '@/i18n';
import { colors, fonts, radii, shadows } from '@/theme';
import type { AIConfig, AttachmentRef } from '@/types/api';

export interface ChatComposerProps {
  transfer: Transfer | null;
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  onStop: () => void;
  onAttach: () => void;
  onOpenModels: () => void;
  onRemoveAttachment: (fileId: string) => void;
  generating: boolean;
  uploading: boolean;
  pending: AttachmentRef[];
  selectedConfig: AIConfig | null;
  webSearch: boolean;
  imageMode: boolean;
  onToggleWebSearch: () => void;
  onToggleImage: () => void;
  aiName: string;
  canSend: boolean;
  bottomInset?: number;
}

function ToolRow({
  icon,
  title,
  hint,
  active,
  disabled,
  onPress,
  testID,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  hint: string;
  active: boolean;
  disabled: boolean;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityState={{ checked: active, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.toolRow, active && styles.toolRowActive, disabled && { opacity: 0.45 }, pressed && { opacity: 0.75 }]}
    >
      <View style={[styles.toolIcon, active && { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder }]}>
        <Ionicons name={icon} size={17} color={active ? colors.primaryGlow : colors.textSecondary} />
      </View>
      <View style={{ flex: 1 }}>
        <AppText variant="smallMedium" style={{ fontSize: 13.5 }}>
          {title}
        </AppText>
        <AppText variant="small" color={colors.textSecondary} numberOfLines={2} style={{ fontSize: 11.5, marginTop: 1 }}>
          {hint}
        </AppText>
      </View>
      <Ionicons
        name={active ? 'checkmark-circle' : 'ellipse-outline'}
        size={20}
        color={active ? colors.primaryGlow : colors.textSecondary}
      />
    </Pressable>
  );
}

export function ChatComposer({
  transfer,
  value,
  onChangeText,
  onSend,
  onStop,
  onAttach,
  onOpenModels,
  onRemoveAttachment,
  generating,
  uploading,
  pending,
  selectedConfig,
  webSearch,
  imageMode,
  onToggleWebSearch,
  onToggleImage,
  aiName,
  canSend,
  bottomInset = 0,
}: ChatComposerProps) {
  const { t } = useI18n();
  const [height, setHeight] = useState(22);
  const [toolsOpen, setToolsOpen] = useState(false);
  const canSearch = !!selectedConfig?.capabilities.includes('web_search');
  const canImage = !!selectedConfig?.capabilities.includes('image_generation') && selectedConfig?.provider !== 'anthropic';
  const issue = attachmentIssue(selectedConfig,pending,imageMode);
  const blocked = issue ? t(issue) : '';
  const showVisionDisclosure = !blocked && imageRoute(selectedConfig).mode === 'auxiliary' && pending.some(file=>file.kind==='image');
  canSend = canSend && !blocked;
  const showSend = generating || canSend;
  const hasActiveTools = (webSearch && canSearch) || (imageMode && canImage);

  return (
    <View style={[styles.wrap, { paddingBottom: Math.max(bottomInset, 8) }]}>
      <View style={[styles.card, shadows.card]}>
        {blocked ? <AppText variant="small" color={colors.warning} style={{marginBottom:6}}>{blocked}</AppText> : null}
        {showVisionDisclosure ? <AppText variant="small" color={colors.textSecondary}>{t('chat.auxiliaryDisclosure')}</AppText> : null}
        {transfer && <View style={{flexDirection:'row',alignItems:'center',gap:8}}>
          <AppText numberOfLines={2} variant="small" style={{flex:1}}>
            {transfer.failed ? t('attachments.uploadFailed',{name:transfer.name}) :
              transfer.name + ' · ' + Math.floor(transfer.ratio*100) + '%'}
          </AppText>
          {transfer.failed && <Pressable accessibilityRole="button" onPress={transfer.retry} style={{paddingVertical:13}}>
            <AppText color={colors.primaryGlow}>{t('common.retry')}</AppText></Pressable>}
          <Pressable accessibilityRole="button" onPress={transfer.cancel} style={{paddingVertical:13}}>
            <AppText>{t('common.cancel')}</AppText></Pressable>
        </View>}
        {pending.length > 0 || uploading ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ marginBottom: 7 }}
            contentContainerStyle={{ gap: 6, alignItems: 'center' }}
          >
            {pending.map((item, index) => {
              const label = item.kind === 'image'
                ? meaningfulImageName(item.original_name) || t('attachments.imageNumber',{number:index+1}) : item.original_name;
              return (
                <View key={item.file_id} style={styles.chip}>
                  {item.kind === 'image' && item.content_url ? (
                    <ImageAttachmentPreview uri={item.content_url} title={label} imageStyle={styles.chipImage} />
                  ) : (
                    <Ionicons name="document-text-outline" size={13} color={colors.primaryGlow} />
                  )}
                  <AppText variant="small" numberOfLines={1} style={{ maxWidth: 118, fontSize: 11.5 }}>
                    {label} · {formatBytes(item.size_bytes)}
                  </AppText>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('common.remove')}
                    hitSlop={8}
                    onPress={() => onRemoveAttachment(item.file_id)}
                  >
                    <Ionicons name="close" size={13} color={colors.textSecondary} />
                  </Pressable>
                </View>
              );
            })}
            {uploading && !transfer ? (
              <View style={styles.chip}>
                <ActivityIndicator size="small" color={colors.primaryGlow} style={{ transform: [{ scale: 0.65 }] }} />
                <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 11.5 }}>
                  {t('activity.taskUpload')}…
                </AppText>
              </View>
            ) : null}
          </ScrollView>
        ) : null}

        {hasActiveTools ? (
          <View style={styles.activeToolsRow}>
            {webSearch && canSearch ? (
              <Pressable testID="chat-active-web-search" onPress={onToggleWebSearch} style={styles.activeToolChip}>
                <Ionicons name="globe-outline" size={12} color={colors.primaryGlow} />
                <AppText style={styles.activeToolText}>{t('chat.webSearchOn')}</AppText>
                <Ionicons name="close" size={11} color={colors.primaryGlow} />
              </Pressable>
            ) : null}
            {imageMode && canImage ? (
              <Pressable testID="chat-active-image" onPress={onToggleImage} style={styles.activeToolChip}>
                <Ionicons name="sparkles-outline" size={12} color={colors.primaryGlow} />
                <AppText style={styles.activeToolText}>{t('chat.imageOn')}</AppText>
                <Ionicons name="close" size={11} color={colors.primaryGlow} />
              </Pressable>
            ) : null}
          </View>
        ) : null}

        <View style={styles.inputRow}>
          <Pressable
            testID="chat-attach-button"
            accessibilityRole="button"
            accessibilityLabel={t('chat.attach')}
            onPress={onAttach}
            hitSlop={5}
            disabled={uploading || generating}
            style={({ pressed }) => [styles.attachBtn, pressed && { opacity: 0.7 }]}
          >
            {uploading ? (
              <ActivityIndicator size="small" color={colors.primaryGlow} style={{ transform: [{ scale: 0.7 }] }} />
            ) : (
              <Ionicons name="add" size={20} color={colors.primaryGlow} />
            )}
          </Pressable>
          <TextInput
            testID="chat-input"
            value={value}
            onChangeText={onChangeText}
            placeholder={t('chat.inputPlaceholder', { name: aiName })}
            placeholderTextColor="rgba(165,161,181,0.55)"
            selectionColor={colors.primaryGlow}
            cursorColor={colors.primaryGlow}
            multiline
            onContentSizeChange={(e) => {
              const next = Math.min(104, Math.max(22, e.nativeEvent.contentSize.height));
              setHeight(next);
            }}
            style={[styles.input, { height }]}
          />
          <Pressable
            testID={generating ? 'chat-stop-button' : 'chat-send-button'}
            accessibilityRole="button"
            accessibilityLabel={generating ? t('chat.stop') : t('chat.send')}
            disabled={!generating && !showSend}
            hitSlop={5}
            onPress={generating ? onStop : onSend}
            style={({ pressed }) => [
              styles.sendBtn,
              generating && styles.stopBtn,
              !generating && !showSend && { opacity: 0.35 },
              pressed && { opacity: 0.8 },
            ]}
          >
            <Ionicons name={generating ? 'stop' : 'arrow-up'} size={generating ? 15 : 18} color={generating ? colors.text : colors.white} />
          </Pressable>
        </View>

        <View style={styles.toolsRow}>
          <Pressable
            testID="chat-model-button"
            accessibilityRole="button"
            accessibilityLabel={t('modelPicker.title')}
            onPress={onOpenModels}
            style={({ pressed }) => [styles.modelChip, pressed && { opacity: 0.75 }]}
          >
            <View style={[styles.modelDot, !selectedConfig && { backgroundColor: colors.textSecondary }]} />
            <AppText
              maxFontSizeMultiplier={1.3}
              style={{
                color: selectedConfig ? colors.text : colors.textSecondary,
                fontFamily: fonts.medium,
                fontSize: 11.5,
                lineHeight: 15,
              }}
              numberOfLines={1}
            >
              {selectedConfig ? selectedConfig.name : t('chat.modelUnset')}
            </AppText>
            <Ionicons name="chevron-down" size={12} color={colors.textSecondary} />
          </Pressable>
          <View style={{ flex: 1 }} />
          <Pressable
            testID="chat-more-button"
            accessibilityRole="button"
            accessibilityLabel={t('chat.toolsLabel')}
            onPress={() => setToolsOpen(true)}
            style={({ pressed }) => [styles.moreBtn, hasActiveTools && styles.moreBtnActive, pressed && { opacity: 0.75 }]}
          >
            <Ionicons name="options-outline" size={14} color={hasActiveTools ? colors.primaryGlow : colors.textSecondary} />
            <AppText maxFontSizeMultiplier={1.3} style={{ color: hasActiveTools ? colors.primaryGlow : colors.textSecondary, fontFamily: fonts.medium, fontSize: 11 }}>
              {t('chat.toolsLabel')}
            </AppText>
            {hasActiveTools ? <View style={styles.activeDot} /> : null}
          </Pressable>
        </View>
      </View>

      <BottomSheet
        visible={toolsOpen}
        onClose={() => setToolsOpen(false)}
        title={t('chat.toolsLabel')}
        subtitle={t('chat.toolsSubtitle')}
        testID="chat-tools-sheet"
      >
        <View style={{ gap: 7, marginTop: 2 }}>
          <ToolRow
            testID="chat-web-search-toggle"
            icon="globe-outline"
            title={t('chat.webSearchOff')}
            hint={canSearch ? t('chat.suggestion3Body') : t('chat.errorWebSearchConfig')}
            active={webSearch && canSearch}
            disabled={!canSearch}
            onPress={() => {
              onToggleWebSearch();
              setToolsOpen(false);
            }}
          />
          <ToolRow
            testID="chat-image-toggle"
            icon="sparkles-outline"
            title={t('chat.imageOff')}
            hint={canImage ? t('chat.suggestion4Body') : t('chat.errorImageConfig')}
            active={imageMode && canImage}
            disabled={!canImage}
            onPress={() => {
              onToggleImage();
              setToolsOpen(false);
            }}
          />
        </View>
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    paddingHorizontal: 12,
    paddingTop: 5,
    backgroundColor: colors.bg,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 8,
    paddingTop: 7,
    paddingBottom: 6,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 28,
    paddingLeft: 5,
    paddingRight: 7,
    borderRadius: radii.sm,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipImage: { width: 20, height: 20, borderRadius: 5, backgroundColor: colors.border },
  activeToolsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    marginBottom: 6,
    paddingHorizontal: 2,
  },
  activeToolChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 24,
    paddingHorizontal: 7,
    borderRadius: radii.pill,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  activeToolText: { color: colors.primaryGlow, fontFamily: fonts.medium, fontSize: 10.5, lineHeight: 14 },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
  },
  attachBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 1,
  },
  input: {
    flex: 1,
    color: colors.text,
    fontFamily: fonts.regular,
    fontSize: 14.5,
    lineHeight: 20,
    paddingTop: 6,
    paddingBottom: 6,
    paddingHorizontal: 2,
    ...(typeof navigator !== 'undefined' && /web/i.test((navigator as { product?: string }).product || '')
      ? ({ outlineStyle: 'none' } as object)
      : {}),
  },
  sendBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 1,
  },
  stopBtn: {
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  toolsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 5,
    paddingTop: 5,
    borderTopWidth: 1,
    borderTopColor: colors.borderSoft,
  },
  modelChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 26,
    paddingHorizontal: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
    maxWidth: 142,
    flexShrink: 1,
  },
  modelDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: colors.primary },
  moreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 26,
    paddingHorizontal: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  moreBtnActive: {
    backgroundColor: colors.primarySoft,
    borderColor: colors.primaryBorder,
  },
  activeDot: { width: 4, height: 4, borderRadius: 2, backgroundColor: colors.primaryGlow },
  toolRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: radii.md,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  toolRowActive: {
    borderColor: colors.primaryBorder,
    backgroundColor: colors.primarySofter,
  },
  toolIcon: {
    width: 32,
    height: 32,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
