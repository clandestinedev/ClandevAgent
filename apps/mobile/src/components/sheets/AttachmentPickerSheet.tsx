import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { useI18n } from '@/i18n';
import { pickDocument, pickImageFromLibrary, takePhoto, type PickedFile } from '@/lib/files';
import { useToast } from '@/store/toast';
import { colors, fonts, radii } from '@/theme';

export function AttachmentPickerSheet({
  visible,
  onClose,
  onPicked,
  allowImages = true,
}: {
  visible: boolean;
  onClose: () => void;
  allowImages?: boolean;
  onPicked: (files: PickedFile[], kind: 'image' | 'document') => void;
}) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [front,setFront] = useState(false);

  const run = async (key: string, fn: () => Promise<PickedFile[]>, kind: 'image' | 'document') => {
    if (busy) return;
    setBusy(key);
    try {
      const files = await fn();
      if (files.length) {
        onClose();
        onPicked(files, kind);
      }
    } catch (error) {
      const message = (error as Error)?.message;
      if (message==='permission_blocked' && Platform.OS!=='web') {
        Alert.alert(t('attachments.permissionTitle'),t('attachments.permissionBody'),[
          {text:t('common.cancel'),style:'cancel'},
          {text:t('tabs.settings'),onPress:()=>void Linking.openSettings().catch(()=>showToast(t('errors.generic'),'danger'))},
        ]);
      } else if (message !== 'permission_denied') {
        showToast(t('errors.generic'), 'danger');
      } else {
        showToast(t('attachments.permissionBody'), 'danger');
      }
    } finally {
      setBusy(null);
    }
  };

  const options: {
    key: string;
    icon: keyof typeof Ionicons.glyphMap;
    title: string;
    hint: string;
    kind: 'image' | 'document';
    fn: () => Promise<PickedFile[]>;
  }[] = [
    {
      key: 'camera',
      icon: 'camera-outline',
      title: t('attachments.cameraTitle'),
      hint: t('attachments.cameraHint'),
      kind: 'image',
      fn: async () => {
        const item = await takePhoto(front);
        return item ? [item] : [];
      },
    },
    {
      key:'gallery',icon:'images-outline',title:t('attachments.galleryTitle'),
      hint:t('attachments.galleryHint'),kind:'image',fn:pickImageFromLibrary,
    },
    {
      key: 'document',
      icon: 'document-text-outline',
      title: t('attachments.documentTitle'),
      hint: t('attachments.documentHint'),
      kind: 'document',
      fn: async () => pickDocument({ multiple: true }),
    },
  ];

  return (
    <BottomSheet
      visible={visible}
      onClose={()=>{if (!busy) onClose();}}
      title={t('attachments.title')}
      subtitle={t('attachments.subtitle')}
      testID="attachment-picker-sheet"
    >
      <View style={{ gap: 6, marginTop: 2 }}>
        {!allowImages ? <AppText color={colors.warning}>{t('chat.errorVision')}</AppText> : null}
        {allowImages && Platform.OS!=='web' && <Pressable accessibilityRole="switch" accessibilityState={{checked:front}}
          disabled={!!busy} style={{minHeight:44,flexDirection:'row',gap:10,alignItems:'center'}} onPress={()=>setFront(!front)}>
          <Ionicons name="camera-reverse-outline" size={20} color={colors.primaryGlow}/>
          <AppText>{t(front?'attachments.front':'attachments.back')}</AppText>
        </Pressable>}
        {options.map((opt) => (
          <Pressable
            key={opt.key}
            testID={`attachment-option-${opt.key}`}
            accessibilityRole="button"
            disabled={!!busy || (opt.kind === 'image' && !allowImages)}
            onPress={() => void run(opt.key, opt.fn, opt.kind)}
            style={({ pressed }) => [styles.option, opt.kind === 'image' && !allowImages && { opacity: 0.5 }, pressed && { opacity: 0.8 }]}
          >
            <View style={styles.iconWrap}>
              {busy === opt.key ? (
                <ActivityIndicator size="small" color={colors.primaryGlow} />
              ) : (
                <Ionicons name={opt.icon} size={18} color={colors.primaryGlow} />
              )}
            </View>
            <View style={{ flex: 1 }}>
              <AppText variant="bodyMedium">{opt.title}</AppText>
              <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 1 }}>
                {opt.hint}
              </AppText>
            </View>
            <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
          </Pressable>
        ))}
      </View>
      <View style={styles.supported}>
        <Ionicons name="shield-checkmark-outline" size={14} color={colors.textSecondary} />
        <AppText variant="small" color={colors.textSecondary} style={{ flex: 1, fontSize: 12 }}>
          {t('attachments.supported')}
        </AppText>
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    padding: 9,
    borderRadius: radii.md,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  iconWrap: {
    width: 34,
    height: 34,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  supported: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
    paddingHorizontal: 2,
  },
});
