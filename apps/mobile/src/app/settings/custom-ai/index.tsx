import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Badge, Card } from '@/components/ui/Card';
import { Button, IconButton } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { Skeleton } from '@/components/ui/Shimmer';
import { CapabilityChips, ProviderGlyph } from '@/components/ui/ProviderBadge';
import { useI18n } from '@/i18n';
import { aiApi } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { hostnameOf } from '@/lib/format';
import { useToast } from '@/store/toast';
import { colors, fonts, radii } from '@/theme';
import type { AIConfig } from '@/types/api';

const PROVIDER_LABEL_KEY: Record<string, string> = {
  openai_compatible: 'customAi.providerOpenAI',
  anthropic: 'customAi.providerAnthropic',
  gemini: 'customAi.providerGemini',
};

export default function CustomAIScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const { showToast } = useToast();
  const [configs, setConfigs] = useState<AIConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<AIConfig | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(
    async (refresh = false) => {
      if (refresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        setConfigs(await aiApi.list());
      } catch (err) {
        setError(describeError(err, t, 'customAi.loadError'));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [t],
  );

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const confirmDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await aiApi.remove(toDelete.id);
      setConfigs((prev) => prev.filter((c) => c.id !== toDelete.id));
      showToast(t('customAi.deleted'), 'success');
      setToDelete(null);
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Screen topInset testID="custom-ai-screen">
      <PageHeader
        compact
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/settings'))}
        eyebrow={t('customAi.eyebrow')}
        title={t('customAi.title')}
        right={
          <IconButton
            testID="add-ai-config-button"
            icon="add"
            variant="primary"
            accessibilityLabel={t('customAi.add')}
            onPress={() => router.push('/settings/custom-ai/edit')}
          />
        }
      />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void load(true)}
            tintColor={colors.primaryGlow}
            colors={[colors.primary]}
          />
        }
      >
        <AppText variant="small" color={colors.textSecondary} style={{ marginBottom: 9, fontSize: 12 }}>
          {t('customAi.subtitle')}
        </AppText>

        {loading ? (
          <View style={{ gap: 7 }}>
            {[0, 1, 2].map((i) => (
              <View key={i} style={styles.skeletonCard}>
                <Skeleton width={32} height={32} radius={10} />
                <View style={{ flex: 1, gap: 6 }}>
                  <Skeleton width="54%" height={12} />
                  <Skeleton width="40%" height={9} />
                  <Skeleton width="72%" height={9} />
                </View>
              </View>
            ))}
          </View>
        ) : error ? (
          <EmptyState
            icon="cloud-offline-outline"
            title={t('common.error')}
            body={error}
            action={<Button label={t('common.retry')} icon="refresh-outline" onPress={() => void load()} fullWidth />}
          />
        ) : configs.length === 0 ? (
          <EmptyState
            icon="hardware-chip-outline"
            title={t('customAi.emptyTitle')}
            body={t('customAi.emptyBody')}
            action={
              <Button
                testID="empty-add-ai-button"
                label={t('customAi.add')}
                icon="add"
                onPress={() => router.push('/settings/custom-ai/edit')}
                fullWidth
              />
            }
          />
        ) : (
          <View style={styles.listCard}>
            {configs.map((cfg, index) => {
              const isSystem = !!cfg.is_system;
              return (
                <View key={cfg.id} style={[styles.row, index > 0 && styles.rowDivider]} testID={`ai-config-${cfg.id}`}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={cfg.name}
                    disabled={isSystem}
                    onPress={() => router.push(`/settings/custom-ai/edit?id=${cfg.id}`)}
                    style={({ pressed }) => [styles.rowMain, pressed && !isSystem && { opacity: 0.85 }]}
                  >
                    <ProviderGlyph provider={cfg.provider} size={32} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <AppText variant="bodyMedium" numberOfLines={1} style={{ flex: 1, fontSize: 14 }}>
                          {cfg.name}
                        </AppText>
                        {isSystem ? (
                          <Badge label={t('customAi.systemBadge')} tone="primary" compact />
                        ) : (
                          <Badge label={t(PROVIDER_LABEL_KEY[cfg.provider] || cfg.provider)} tone="neutral" compact />
                        )}
                      </View>
                      <AppText variant="mono" color={colors.textSecondary} numberOfLines={1} style={{ fontSize: 10, marginTop: 1 }}>
                        {cfg.model_id} · {hostnameOf(cfg.base_url)}
                      </AppText>
                      <View style={{ marginTop: 4 }}>
                        <CapabilityChips capabilities={cfg.capabilities} t={t} max={4} />
                      </View>
                    </View>
                    <Ionicons
                      name={isSystem ? 'lock-closed-outline' : 'chevron-forward'}
                      size={15}
                      color={isSystem ? colors.primaryGlow : colors.textSecondary}
                    />
                  </Pressable>
                  {!isSystem ? (
                    <IconButton
                      testID={`delete-ai-config-${cfg.id}`}
                      icon="trash-outline"
                      size={28}
                      variant="ghost"
                      color={colors.textSecondary}
                      accessibilityLabel={t('customAi.delete')}
                      onPress={() => setToDelete(cfg)}
                    />
                  ) : null}
                </View>
              );
            })}
          </View>
        )}

        <View style={styles.securityCard}>
          <Ionicons name="shield-checkmark-outline" size={15} color={colors.primaryGlow} />
          <AppText variant="small" color={colors.textSecondary} style={{ flex: 1, fontSize: 11.5 }}>
            {t('customAi.apiKeyHint')}
          </AppText>
        </View>
      </ScrollView>

      <ConfirmDialog
        visible={!!toDelete}
        title={t('customAi.deleteTitle')}
        body={t('customAi.deleteBody', { name: toDelete?.name || '' })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleting}
        onCancel={() => setToDelete(null)}
        onConfirm={() => void confirmDelete()}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: {
    paddingHorizontal: 16,
    paddingTop: 2,
    paddingBottom: 22,
  },
  listCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingLeft: 10,
    paddingRight: 4,
    paddingVertical: 8,
  },
  rowDivider: {
    borderTopWidth: 1,
    borderTopColor: colors.borderSoft,
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    minWidth: 0,
  },
  securityCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginTop: 12,
    padding: 10,
    borderRadius: radii.md,
    backgroundColor: colors.primarySofter,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  skeletonCard: {
    flexDirection: 'row',
    gap: 9,
    padding: 10,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  mono: {
    fontFamily: fonts.mono,
  },
});
