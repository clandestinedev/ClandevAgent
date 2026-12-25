import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { CapabilityChips, ProviderGlyph } from '@/components/ui/ProviderBadge';
import { Skeleton } from '@/components/ui/Shimmer';
import { useI18n } from '@/i18n';
import { colors, fonts, radii } from '@/theme';
import type { AIConfig } from '@/types/api';

export function ModelPickerSheet({
  visible,
  onClose,
  configs,
  loading,
  error,
  selectedId,
  onSelect,
  onRetry,
  title,
}: {
  visible: boolean;
  onClose: () => void;
  configs: AIConfig[];
  loading: boolean;
  error?: string | null;
  selectedId?: string | null;
  onSelect: (config: AIConfig) => void;
  onRetry?: () => void;
  title?: string;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!visible) setQuery('');
  }, [visible]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return configs;
    return configs.filter((c) =>
      [c.name, c.model_id, c.provider, c.base_url].some((v) => v.toLowerCase().includes(q)),
    );
  }, [configs, query]);

  const manage = () => {
    onClose();
    router.push('/settings/custom-ai');
  };

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title={title ?? t('modelPicker.title')}
      subtitle={t('modelPicker.subtitle')}
      testID="model-picker-sheet"
      footer={
        <Button
          label={t('modelPicker.manage')}
          variant="secondary"
          icon="options-outline"
          onPress={manage}
          fullWidth
        />
      }
    >
      {loading && configs.length === 0 ? (
        <View style={{ gap: 7, paddingVertical: 4 }}>
          {[0, 1, 2].map((i) => (
            <View key={i} style={styles.skeletonRow}>
              <Skeleton width={32} height={32} radius={10} />
              <View style={{ flex: 1, gap: 3 }}>
                <Skeleton width="55%" height={12} />
                <Skeleton width="38%" height={9} />
              </View>
            </View>
          ))}
        </View>
      ) : error && configs.length === 0 ? (
        <EmptyState
          icon="cloud-offline-outline"
          title={t('common.error')}
          body={error}
          compact
          action={onRetry ? <Button label={t('common.retry')} variant="secondary" onPress={onRetry} fullWidth /> : undefined}
        />
      ) : configs.length === 0 ? (
        <EmptyState
          icon="hardware-chip-outline"
          title={t('modelPicker.emptyTitle')}
          body={t('modelPicker.emptyBody')}
          compact
          action={<Button label={t('chat.addCustomAi')} icon="add" onPress={manage} fullWidth />}
        />
      ) : (
        <>
          <Input
            leftIcon="search-outline"
            placeholder={t('modelPicker.searchPlaceholder')}
            value={query}
            onChangeText={setQuery}
            containerStyle={{ marginTop: 2, marginBottom: 8 }}
          />
          {filtered.length === 0 ? (
            <AppText variant="small" color={colors.textSecondary} align="center" style={{ paddingVertical: 20 }}>
              {t('modelPicker.noMatch')}
            </AppText>
          ) : (
            <View style={{ gap: 6 }}>
              {filtered.map((cfg) => {
                const selected = cfg.id === selectedId;
                return (
                  <Pressable
                    key={cfg.id}
                    testID={`model-option-${cfg.id}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => {
                      onSelect(cfg);
                      onClose();
                    }}
                    style={({ pressed }) => [
                      styles.row,
                      selected && styles.rowSelected,
                      pressed && { opacity: 0.82 },
                    ]}
                  >
                    <ProviderGlyph provider={cfg.provider} />
                    <View style={{ flex: 1, gap: 3 }}>
                      <View style={styles.nameRow}>
                        <AppText variant="smallMedium" numberOfLines={1} style={{ flex: 1 }}>
                          {cfg.name}
                        </AppText>
                        {cfg.is_system ? (
                          <Badge label={t('modelPicker.freeBadge')} tone="primary" icon="sparkles-outline" compact />
                        ) : null}
                        {selected ? (
                          <View style={styles.check}>
                            <Ionicons name="checkmark" size={12} color={colors.primaryGlow} />
                          </View>
                        ) : null}
                      </View>
                      <AppText variant="mono" color={colors.textSecondary} numberOfLines={1} style={{ fontSize: 10 }}>
                        {cfg.model_id}
                      </AppText>
                      <CapabilityChips capabilities={cfg.capabilities} max={4} t={t} />
                    </View>
                  </Pressable>
                );
              })}
            </View>
          )}
        </>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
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
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  check: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  skeletonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    padding: 9,
    borderRadius: radii.md,
    backgroundColor: colors.elevated,
  },
});
