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
import { useI18n } from '@/i18n';
import { templateApi } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { formatRelative } from '@/lib/format';
import { useToast } from '@/store/toast';
import { colors, fonts, radii } from '@/theme';
import type { DocumentTemplate } from '@/types/api';

const FORMAT_LABEL: Record<string, string> = {
  docx: 'DOCX',
  pdf: 'PDF',
  text: 'TEXT',
  sheet: 'SHEET',
};

export default function CustomDocScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const { showToast } = useToast();
  const [templates, setTemplates] = useState<DocumentTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<DocumentTemplate | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(
    async (refresh = false) => {
      if (refresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        setTemplates(await templateApi.list());
      } catch (err) {
        setError(describeError(err, t, 'customDoc.loadError'));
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

  const toggleFavorite = async (tpl: DocumentTemplate) => {
    if (busyId) return;
    setBusyId(tpl.id);
    try {
      const updated = await templateApi.update(tpl.id, { is_favorite: !tpl.is_favorite });
      setTemplates((prev) => prev.map((item) => (item.id === tpl.id ? updated : item)));
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    } finally {
      setBusyId(null);
    }
  };

  const setDefault = async (tpl: DocumentTemplate) => {
    if (busyId) return;
    setBusyId(tpl.id);
    try {
      const updated = await templateApi.update(tpl.id, { is_default: true });
      setTemplates((prev) =>
        prev
          .map((item) => (item.id === tpl.id ? updated : item.is_default ? { ...item, is_default: false } : item))
          .sort((a, b) => Number(b.is_default) - Number(a.is_default) || Number(b.is_favorite) - Number(a.is_favorite)),
      );
      showToast(t('customDoc.defaultSet'), 'success');
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await templateApi.remove(toDelete.id);
      setTemplates((prev) => prev.filter((item) => item.id !== toDelete.id));
      showToast(t('customDoc.deleted'), 'success');
      setToDelete(null);
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Screen topInset testID="custom-doc-screen">
      <PageHeader
        compact
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/settings'))}
        eyebrow={t('customDoc.eyebrow')}
        title={t('customDoc.title')}
        right={
          <Button
            label={t('customDoc.add')}
            icon="add"
            size="sm"
            onPress={() => router.push('/settings/custom-doc/edit')}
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
          {t('customDoc.subtitle')}
        </AppText>

        {loading ? (
          <View style={{ gap: 7 }}>
            {[0, 1, 2].map((i) => (
              <View key={i} style={styles.skeletonCard}>
                <Skeleton width={32} height={32} radius={10} />
                <View style={{ flex: 1, gap: 6 }}>
                  <Skeleton width="60%" height={12} />
                  <Skeleton width="42%" height={9} />
                  <Skeleton width="86%" height={9} />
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
        ) : templates.length === 0 ? (
          <EmptyState
            icon="documents-outline"
            title={t('customDoc.emptyTitle')}
            body={t('customDoc.emptyBody')}
            action={
              <Button
                label={t('customDoc.add')}
                icon="add"
                onPress={() => router.push('/settings/custom-doc/edit')}
                fullWidth
              />
            }
          />
        ) : (
          <>
            <AppText variant="eyebrow" color={colors.textSecondary} style={{ marginBottom: 6, marginLeft: 2, fontSize: 9 }}>
              {t('customDoc.count', { count: templates.length }).toUpperCase()}
            </AppText>
            <View style={styles.listCard}>
              {templates.map((tpl, index) => (
                <View
                  key={tpl.id}
                  style={[styles.row, index > 0 && styles.rowDivider]}
                  testID={`template-card-${tpl.id}`}
                >
                  <View style={styles.cardTop}>
                    <View style={styles.iconWrap}>
                      <Ionicons name="document-text-outline" size={16} color={colors.primaryGlow} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <AppText variant="bodyMedium" numberOfLines={1} style={{ fontSize: 14 }}>
                        {tpl.name}
                      </AppText>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3, flexWrap: 'wrap' }}>
                        <Badge label={tpl.category || 'General'} tone="neutral" compact />
                        <Badge label={FORMAT_LABEL[tpl.structure.format] || 'DOC'} tone="neutral" compact />
                        {tpl.is_default ? <Badge label={t('customDoc.defaultBadge')} compact icon="checkmark-circle-outline" /> : null}
                        {tpl.is_favorite ? <Badge label={t('customDoc.favorite')} tone="warning" compact icon="star" /> : null}
                      </View>
                      <View style={styles.metaRow}>
                        <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5 }}>
                          {t('customDoc.blocksCount', { count: tpl.structure.blocks.length }).toUpperCase()}
                        </AppText>
                        <View style={styles.metaDot} />
                        <AppText variant="mono" color={colors.textSecondary} numberOfLines={1} style={{ fontSize: 9.5 }}>
                          {formatRelative(tpl.updated_at, t)}
                        </AppText>
                      </View>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={tpl.is_favorite ? t('customDoc.unfavorite') : t('customDoc.favorite')}
                      disabled={busyId === tpl.id}
                      onPress={() => void toggleFavorite(tpl)}
                      hitSlop={8}
                      style={({ pressed }) => [styles.starBtn, pressed && { opacity: 0.7 }]}
                    >
                      <Ionicons
                        name={tpl.is_favorite ? 'star' : 'star-outline'}
                        size={17}
                        color={tpl.is_favorite ? colors.warning : colors.textSecondary}
                      />
                    </Pressable>
                  </View>

                  <View style={styles.actionsRow}>
                    <Pressable
                      testID={`template-preview-${tpl.id}`}
                      accessibilityRole="button"
                      onPress={() => router.push(`/document-preview?templateId=${tpl.id}`)}
                      style={({ pressed }) => [styles.actionBtn, pressed && { opacity: 0.75 }]}
                    >
                      <Ionicons name="eye-outline" size={14} color={colors.text} />
                      <AppText style={styles.actionText}>{t('customDoc.preview')}</AppText>
                    </Pressable>
                    <Pressable
                      testID={`template-edit-${tpl.id}`}
                      accessibilityRole="button"
                      onPress={() => router.push(`/settings/custom-doc/edit?id=${tpl.id}`)}
                      style={({ pressed }) => [styles.actionBtn, pressed && { opacity: 0.75 }]}
                    >
                      <Ionicons name="create-outline" size={14} color={colors.text} />
                      <AppText style={styles.actionText}>{t('common.edit')}</AppText>
                    </Pressable>
                    <View style={{ flex: 1 }} />
                    {!tpl.is_default ? (
                      <IconButton
                        icon="checkmark-done-outline"
                        size={28}
                        variant="ghost"
                        color={colors.primaryGlow}
                        disabled={busyId === tpl.id}
                        accessibilityLabel={t('customDoc.setDefault')}
                        onPress={() => void setDefault(tpl)}
                      />
                    ) : null}
                    <IconButton
                      testID={`template-delete-${tpl.id}`}
                      icon="trash-outline"
                      size={28}
                      variant="ghost"
                      color={colors.textSecondary}
                      accessibilityLabel={t('common.delete')}
                      onPress={() => setToDelete(tpl)}
                    />
                  </View>
                </View>
              ))}
            </View>
          </>
        )}
      </ScrollView>

      <ConfirmDialog
        visible={!!toDelete}
        title={t('customDoc.deleteTitle')}
        body={t('customDoc.deleteBody', { name: toDelete?.name || '' })}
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
    paddingHorizontal: 10,
    paddingTop: 9,
    paddingBottom: 6,
  },
  rowDivider: {
    borderTopWidth: 1,
    borderTopColor: colors.borderSoft,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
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
  starBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 5,
  },
  metaDot: {
    width: 3,
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.border,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 5,
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: colors.borderSoft,
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 28,
    paddingHorizontal: 7,
    borderRadius: radii.xs,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  actionText: {
    color: colors.text,
    fontFamily: fonts.medium,
    fontSize: 11.5,
    lineHeight: 15,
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
});
