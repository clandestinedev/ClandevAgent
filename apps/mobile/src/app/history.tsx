import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button, IconButton } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { Skeleton } from '@/components/ui/Shimmer';
import { useI18n } from '@/i18n';
import { chatApi } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { formatRelative } from '@/lib/format';
import { useToast } from '@/store/toast';
import { colors, fonts, radii } from '@/theme';
import type { Chat } from '@/types/api';

export default function ChatHistoryScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const { showToast } = useToast();
  const [chats, setChats] = useState<Chat[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [toDelete, setToDelete] = useState<Chat | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        setChats(await chatApi.list());
      } catch (err) {
        setError(describeError(err, t));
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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return chats;
    return chats.filter((c) =>
      [c.title, c.last_message || ''].some((value) => value.toLowerCase().includes(q)),
    );
  }, [chats, query]);

  const groups = useMemo(() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const today: Chat[] = [];
    const earlier: Chat[] = [];
    for (const chat of filtered) {
      const updated = new Date(chat.updated_at).getTime();
      if (updated >= start.getTime()) today.push(chat);
      else earlier.push(chat);
    }
    return { today, earlier };
  }, [filtered]);

  const confirmDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await chatApi.remove(toDelete.id);
      setChats((prev) => prev.filter((c) => c.id !== toDelete.id));
      showToast(t('chat.chatDeleted'), 'success');
      setToDelete(null);
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    } finally {
      setDeleting(false);
    }
  };

  const renderChat = (chat: Chat) => (
    <View key={chat.id} style={styles.chatCard}>
      <Pressable
        testID={`history-item-${chat.id}`}
        accessibilityRole="button"
        accessibilityLabel={chat.title}
        onPress={() => router.push(`/chat/${chat.id}`)}
        style={({ pressed }) => [styles.chatMain, pressed && { opacity: 0.82 }]}
      >
        <View style={styles.chatIcon}>
          <Ionicons name="chatbubble-ellipses-outline" size={16} color={colors.primaryGlow} />
        </View>
        <View style={{ flex: 1 }}>
          <AppText variant="bodyMedium" numberOfLines={1} style={{ fontSize: 14 }}>
            {chat.title}
          </AppText>
          <AppText variant="small" color={colors.textSecondary} numberOfLines={1} style={{ marginTop: 1, fontSize: 11.5 }}>
            {chat.last_message || t('chat.emptyHistory')}
          </AppText>
          <View style={styles.metaRow}>
            <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5 }}>
              {formatRelative(chat.updated_at, t)}
            </AppText>
            <View style={styles.metaDot} />
            <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5 }}>
              {t('chat.messagesCount', { count: chat.message_count ?? 0 })}
            </AppText>
          </View>
        </View>
      </Pressable>
      <IconButton
        icon="trash-outline"
        size={28}
        variant="ghost"
        color={colors.textSecondary}
        accessibilityLabel={t('common.delete')}
        onPress={() => setToDelete(chat)}
      />
    </View>
  );

  return (
    <Screen topInset testID="history-screen">
      <PageHeader
        compact
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/chat'))}
        eyebrow={t('chat.eyebrow')}
        title={t('chat.history')}
        right={
          <IconButton
            icon="add"
            variant="primary"
            accessibilityLabel={t('chat.newChat')}
            onPress={() => router.push('/chat')}
          />
        }
      />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={0}>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.scroll}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void load(true)}
              tintColor={colors.primaryGlow}
              colors={[colors.primary]}
            />
          }
        >
        {loading ? (
          <View style={{ gap: 7 }}>
            {[0, 1, 2, 3].map((i) => (
              <View key={i} style={styles.skeletonCard}>
                <Skeleton width={32} height={32} radius={10} />
                <View style={{ flex: 1, gap: 6 }}>
                  <Skeleton width="65%" height={12} />
                  <Skeleton width="86%" height={9} />
                  <Skeleton width="35%" height={8} />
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
        ) : chats.length === 0 ? (
          <EmptyState
            icon="chatbubbles-outline"
            title={t('chat.emptyHistory')}
            body={t('chat.historySubtitle')}
            action={
              <Button label={t('chat.startFirst')} icon="add" onPress={() => router.push('/chat')} fullWidth />
            }
          />
        ) : (
          <>
            <Input
              leftIcon="search-outline"
              placeholder={t('chat.searchHistory')}
              value={query}
              onChangeText={setQuery}
              containerStyle={{ marginBottom: 9 }}
            />
            {filtered.length === 0 ? (
              <EmptyState icon="search-outline" title={t('chat.emptyHistory')} compact />
            ) : (
              <>
                {groups.today.length > 0 ? (
                  <View>
                    <AppText variant="eyebrow" color={colors.textSecondary} style={styles.groupLabel}>
                      {t('common.today').toUpperCase()}
                    </AppText>
                    <View style={styles.listCard}>{groups.today.map(renderChat)}</View>
                  </View>
                ) : null}
                {groups.earlier.length > 0 ? (
                  <View style={{ marginTop: 12 }}>
                    <AppText variant="eyebrow" color={colors.textSecondary} style={styles.groupLabel}>
                      {t('common.earlier').toUpperCase()}
                    </AppText>
                    <View style={styles.listCard}>{groups.earlier.map(renderChat)}</View>
                  </View>
                ) : null}
              </>
            )}
          </>
        )}
        </ScrollView>
      </KeyboardAvoidingView>

      <ConfirmDialog
        visible={!!toDelete}
        title={t('chat.deleteChatTitle')}
        body={t('chat.deleteChatBody', { title: toDelete?.title || '' })}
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
  groupLabel: {
    marginBottom: 5,
    marginLeft: 2,
    fontSize: 9,
  },
  listCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  chatCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSoft,
    paddingLeft: 9,
    paddingRight: 4,
    paddingVertical: 7,
  },
  chatMain: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    flex: 1,
  },
  chatIcon: {
    width: 32,
    height: 32,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 4,
  },
  metaDot: {
    width: 3,
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.border,
  },
  deleteBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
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
