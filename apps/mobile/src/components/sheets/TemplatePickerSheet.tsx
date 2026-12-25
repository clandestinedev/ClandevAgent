import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Badge } from '@/components/ui/Card';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { useI18n } from '@/i18n';
import { colors, fonts, radii } from '@/theme';
import type { DocumentTemplate } from '@/types/api';

export function TemplatePickerSheet({
  visible,
  onClose,
  templates,
  selectedId,
  onSelect,
  onManage,
}: {
  visible: boolean;
  onClose: () => void;
  templates: DocumentTemplate[];
  selectedId?: string | null;
  onSelect: (template: DocumentTemplate) => void;
  onManage?: () => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const manage = () => {
    onClose();
    if (onManage) onManage();
    else router.push('/settings/custom-doc');
  };
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title={t('dropDoc.templateSheetTitle')}
      subtitle={t('dropDoc.templateSheetSubtitle')}
      testID="template-picker-sheet"
      footer={
        <Button
          label={t('dropDoc.manageTemplates')}
          variant="secondary"
          icon="albums-outline"
          onPress={manage}
          fullWidth
        />
      }
    >
      {templates.length === 0 ? (
        <EmptyState
          icon="documents-outline"
          title={t('dropDoc.noTemplatesTitle')}
          body={t('dropDoc.noTemplatesBody')}
          compact
          action={<Button label={t('dropDoc.goToCustomDoc')} icon="add" onPress={manage} fullWidth />}
        />
      ) : (
        <View style={{ gap: 6 }}>
          {templates.map((tpl) => {
            const selected = tpl.id === selectedId;
            return (
              <Pressable
                key={tpl.id}
                testID={`template-option-${tpl.id}`}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => {
                  onSelect(tpl);
                  onClose();
                }}
                style={({ pressed }) => [styles.row, selected && styles.rowSelected, pressed && { opacity: 0.82 }]}
              >
                <View style={styles.iconWrap}>
                  <Ionicons name="document-text-outline" size={16} color={colors.primaryGlow} />
                </View>
                <View style={{ flex: 1, gap: 3 }}>
                  <AppText variant="smallMedium" numberOfLines={1}>
                    {tpl.name}
                  </AppText>
                  <AppText variant="small" color={colors.textSecondary} numberOfLines={1} style={{ fontSize: 11.5 }}>
                    {tpl.category} · {t('customDoc.blocksCount', { count: tpl.structure.blocks.length })}
                  </AppText>
                  <View style={{ flexDirection: 'row', gap: 6, marginTop: 3 }}>
                    {tpl.is_default ? <Badge label={t('dropDoc.defaultBadge')} compact /> : null}
                    {tpl.is_favorite ? (
                      <Badge label={t('dropDoc.favoriteBadge')} tone="warning" icon="star" compact />
                    ) : null}
                  </View>
                </View>
                {selected ? (
                  <View style={styles.check}>
                    <Ionicons name="checkmark" size={12} color={colors.primaryGlow} />
                  </View>
                ) : (
                  <Ionicons name="chevron-forward" size={15} color={colors.textSecondary} />
                )}
              </Pressable>
            );
          })}
        </View>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    padding: 9,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.elevated,
  },
  rowSelected: {
    borderColor: colors.primaryBorder,
    backgroundColor: colors.primarySofter,
  },
  iconWrap: {
    width: 32,
    height: 32,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  check: {
    width: 21,
    height: 21,
    borderRadius: 11,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fonts: {
    fontFamily: fonts.medium,
  },
});
