import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Switch, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { Card } from '@/components/ui/Card';
import { Button, IconButton } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { Skeleton } from '@/components/ui/Shimmer';
import { useI18n } from '@/i18n';
import { memoryApi, templateApi } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { formatRelative } from '@/lib/format';
import { useAuth } from '@/store/auth';
import { useToast } from '@/store/toast';
import { colors, radii } from '@/theme';
import type { Memory } from '@/types/api';

export default function MemoryScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const { user, updateProfile } = useAuth();
  const { showToast } = useToast();
  const [memories, setMemories] = useState<Memory[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<Memory | null>(null);
  const [text, setText] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [toDelete, setToDelete] = useState<Memory | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(
    async (refresh = false) => {
      if (refresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        setMemories(await memoryApi.list());
      } catch (err) {
        setError(describeError(err, t, 'memory.loadError'));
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

  const toggleEnabled = async (value: boolean) => {
    if (toggleBusy) return;
    setToggleBusy(true);
    try {
      await updateProfile({ memory_enabled: value });
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    } finally {
      setToggleBusy(false);
    }
  };

  const openAdd = () => {
    setEditing(null);
    setText('');
    setInputError(null);
    setSheetOpen(true);
  };

  const openEdit = (memory: Memory) => {
    setEditing(memory);
    setText(memory.content);
    setInputError(null);
    setSheetOpen(true);
  };

  const saveMemory = async () => {
    const content = text.trim();
    if (!content) {
      setInputError(t('memory.validationEmpty'));
      return;
    }
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      if (editing) {
        const updated = await memoryApi.update(editing.id, content);
        setMemories((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      } else {
        const created = await memoryApi.create(content);
        setMemories((prev) => [created, ...prev]);
      }
      showToast(t('memory.saved'), 'success');
      setSheetOpen(false);
    } catch (err) {
      setInputError(describeError(err, t));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await memoryApi.remove(toDelete.id);
      setMemories((prev) => prev.filter((m) => m.id !== toDelete.id));
      showToast(t('memory.deleted'), 'success');
      setToDelete(null);
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Screen topInset testID="memory-screen">
      <PageHeader
        compact
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/settings'))}
        eyebrow={t('memory.eyebrow')}
        title={t('memory.title')}
        right={
          <IconButton
            testID="add-memory-button"
            icon="add"
            variant="primary"
            size={34}
            accessibilityLabel={t('memory.add')}
            onPress={openAdd}
          />
        }
      />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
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
          {t('memory.subtitle')}
        </AppText>

        <Card style={styles.toggleCard}>
          <View style={styles.toggleIcon}>
            <Ionicons name="sparkles-outline" size={16} color={colors.primaryGlow} />
          </View>
          <View style={{ flex: 1 }}>
            <AppText variant="bodyMedium" style={{ fontSize: 14 }}>
              {t('memory.enableTitle')}
            </AppText>
            <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 1, fontSize: 11.5 }}>
              {t('memory.enableDesc')}
            </AppText>
          </View>
          <Switch
            testID="memory-toggle"
            value={!!user?.memory_enabled}
            disabled={toggleBusy}
            onValueChange={(value) => void toggleEnabled(value)}
            trackColor={{ false: colors.border, true: colors.primary }}
            thumbColor={user?.memory_enabled ? colors.primaryGlow : colors.textSecondary}
            ios_backgroundColor={colors.border}
          />
        </Card>

        {!user?.memory_enabled ? (
          <View style={styles.infoBox}>
            <Ionicons name="information-circle-outline" size={15} color={colors.warning} />
            <AppText variant="small" color={colors.warning} style={{ flex: 1, fontSize: 12 }}>
              {t('memory.disabledHint')}
            </AppText>
          </View>
        ) : null}

        <View style={styles.listHeader}>
          <AppText variant="eyebrow" color={colors.textSecondary}>
            {memories.length > 0 ? t('memory.count', { count: memories.length }).toUpperCase() : t('memory.title').toUpperCase()}
          </AppText>
          <Button label={t('memory.add')} icon="add" variant="soft" size="sm" onPress={openAdd} />
        </View>

        {loading ? (
          <View style={{ gap: 7 }}>
            {[0, 1, 2].map((i) => (
              <View key={i} style={styles.skeletonCard}>
                <View style={{ flex: 1, gap: 6 }}>
                  <Skeleton width="92%" height={11} />
                  <Skeleton width="64%" height={11} />
                  <Skeleton width="30%" height={8} />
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
        ) : memories.length === 0 ? (
          <EmptyState
            icon="sparkles-outline"
            title={t('memory.emptyTitle')}
            body={t('memory.emptyBody')}
            action={<Button label={t('memory.add')} icon="add" onPress={openAdd} fullWidth />}
          />
        ) : (
          <View style={styles.listCard}>
            {memories.map((memory, index) => (
              <View key={memory.id} style={[styles.memoryRow, index > 0 && styles.memoryRowDivider]}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                  <View style={styles.memoryDot} />
                  <AppText variant="small" style={{ flex: 1, fontSize: 13, lineHeight: 19 }}>
                    {memory.content}
                  </AppText>
                </View>
                <View style={styles.memoryFooter}>
                  <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5 }}>
                    {formatRelative(memory.updated_at, t)}
                  </AppText>
                  <View style={{ flex: 1 }} />
                  <IconButton
                    icon="create-outline"
                    size={28}
                    variant="ghost"
                    color={colors.textSecondary}
                    accessibilityLabel={t('common.edit')}
                    onPress={() => openEdit(memory)}
                  />
                  <IconButton
                    icon="trash-outline"
                    size={28}
                    variant="ghost"
                    color={colors.textSecondary}
                    accessibilityLabel={t('common.delete')}
                    onPress={() => setToDelete(memory)}
                  />
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      <BottomSheet
        visible={sheetOpen}
        onClose={() => {
          if (!saving) setSheetOpen(false);
        }}
        title={editing ? t('memory.editTitle') : t('memory.addTitle')}
        subtitle={t('memory.subtitle')}
        testID="memory-sheet"
        footer={
          <Button
            testID="save-memory-button"
            label={saving ? t('common.saving') : t('memory.save')}
            icon="save-outline"
            loading={saving}
            onPress={() => void saveMemory()}
            fullWidth
          />
        }
      >
        <Input
          testID="memory-input"
          value={text}
          onChangeText={(value) => {
            setText(value);
            if (inputError) setInputError(null);
          }}
          placeholder={t('memory.placeholder')}
          multiline
          maxLength={2000}
          error={inputError}
          inputStyle={{ minHeight: 96 }}
          containerStyle={{ marginTop: 4 }}
        />
      </BottomSheet>

      <ConfirmDialog
        visible={!!toDelete}
        title={t('memory.deleteTitle')}
        body={t('memory.deleteBody')}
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
    paddingBottom: 24,
  },
  toggleCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
  },
  toggleIcon: {
    width: 32,
    height: 32,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    marginTop: 8,
    padding: 9,
    borderRadius: radii.sm,
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: 'rgba(251,191,107,0.3)',
  },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
    marginBottom: 6,
  },
  listCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  memoryRow: {
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 2,
  },
  memoryRowDivider: {
    borderTopWidth: 1,
    borderTopColor: colors.borderSoft,
  },
  memoryDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.primaryGlow,
    marginTop: 7,
  },
  memoryFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 2,
    marginLeft: 13,
  },
  skeletonCard: {
    flexDirection: 'row',
    padding: 10,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
});
