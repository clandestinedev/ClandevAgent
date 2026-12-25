import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ActivityButton } from '@/components/ui/ActivityButton';
import { AppText } from '@/components/ui/AppText';
import { Avatar } from '@/components/ui/Avatar';
import { Card } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ClandevLogo } from '@/components/ui/Logo';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { useI18n } from '@/i18n';
import { aiApi, templateApi } from '@/lib/api';
import { useAuth } from '@/store/auth';
import { useToast } from '@/store/toast';
import { colors, fonts, radii } from '@/theme';

function SettingsRow({
  icon,
  iconTone = 'primary',
  title,
  description,
  value,
  onPress,
  testID,
  danger = false,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  iconTone?: 'primary' | 'plain';
  title: string;
  description?: string;
  value?: string;
  onPress: () => void;
  testID?: string;
  danger?: boolean;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.elevated }]}
    >
      <View
        style={[
          styles.rowIcon,
          iconTone === 'plain' && { backgroundColor: colors.elevated, borderColor: colors.border },
          danger && { backgroundColor: colors.dangerSoft, borderColor: 'rgba(248,113,113,0.3)' },
        ]}
      >
        <Ionicons
          name={icon}
          size={16}
          color={danger ? colors.danger : iconTone === 'plain' ? colors.textSecondary : colors.primaryGlow}
        />
      </View>
      <View style={{ flex: 1 }}>
        <AppText variant="bodyMedium" color={danger ? colors.danger : colors.text} style={{ fontSize: 13.5 }}>
          {title}
        </AppText>
        {description ? (
          <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 1, fontSize: 12 }} numberOfLines={1}>
            {description}
          </AppText>
        ) : null}
      </View>
      {value ? (
        <View style={styles.valueChip}>
          <AppText style={{ color: colors.primaryGlow, fontFamily: fonts.monoMedium, fontSize: 10.5 }}>
            {value}
          </AppText>
        </View>
      ) : null}
      <Ionicons name="chevron-forward" size={15} color={danger ? colors.danger : colors.textSecondary} />
    </Pressable>
  );
}

export default function SettingsScreen() {
  const { t, locale } = useI18n();
  const { user, logout } = useAuth();
  const router = useRouter();
  const { showToast } = useToast();
  const [counts, setCounts] = useState<{ ai: number | null; templates: number | null }>({ ai: null, templates: null });
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      (async () => {
        try {
          const [configs, templates] = await Promise.all([aiApi.list(), templateApi.list()]);
          if (active) setCounts({ ai: configs.length, templates: templates.length });
        } catch {
          // Counts are secondary; keep previous values.
        }
      })();
      return () => {
        active = false;
      };
    }, []),
  );

  const confirmLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      showToast(t('settings.loggedOut'), 'success');
    } catch {
      showToast(t('errors.generic'), 'danger');
    } finally {
      setLoggingOut(false);
      setLogoutOpen(false);
    }
  };

  const aiName = (user?.ai_nickname || '').trim() || 'Clandev';
  const userName = (user?.nickname || user?.name || '').trim();

  return (
    <Screen topInset testID="settings-screen">
      <PageHeader compact eyebrow={t('settings.eyebrow')} title={t('settings.title')} right={<ActivityButton compact />} />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Card style={styles.profileCard}>
          <Avatar uri={user?.avatar_url} name={user?.name} size={42} />
          <View style={{ flex: 1 }}>
            <AppText variant="bodyMedium" numberOfLines={1} style={{ fontSize: 14.5 }}>
              {user?.name || 'Clandev User'}
            </AppText>
            <AppText variant="small" color={colors.textSecondary} numberOfLines={1} style={{ marginTop: 2 }}>
              {user?.email}
            </AppText>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
              <View style={styles.googleBadge}>
                <Ionicons name="checkmark-circle" size={13} color={colors.primaryGlow} />
                <AppText style={{ color: colors.primaryGlow, fontFamily: fonts.medium, fontSize: 11 }}>
                  {t('settings.profileGoogle')}
                </AppText>
              </View>
              <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5 }}>
                {t('settings.membership')}
              </AppText>
            </View>
          </View>
        </Card>

        <AppText variant="eyebrow" color={colors.textSecondary} style={styles.sectionLabel}>
          {t('settings.workspaceSection').toUpperCase()}
        </AppText>
        <Card padded={false} style={{ overflow: 'hidden' }}>
          <SettingsRow
            testID="settings-custom-ai"
            icon="hardware-chip-outline"
            title={t('settings.customAi')}
            description={counts.ai === null ? t('settings.customAiEmpty') : counts.ai === 0 ? t('settings.customAiEmpty') : t('settings.customAiDesc', { count: counts.ai })}
            value={counts.ai !== null ? String(counts.ai) : undefined}
            onPress={() => router.push('/settings/custom-ai')}
          />
          <View style={styles.divider} />
          <SettingsRow
            testID="settings-custom-doc"
            icon="documents-outline"
            title={t('settings.customDoc')}
            description={counts.templates === null ? t('settings.customDocEmpty') : counts.templates === 0 ? t('settings.customDocEmpty') : t('settings.customDocDesc', { count: counts.templates })}
            value={counts.templates !== null ? String(counts.templates) : undefined}
            onPress={() => router.push('/settings/custom-doc')}
          />
          <View style={styles.divider} />
          <SettingsRow
            testID="settings-memory"
            icon="sparkles-outline"
            title={t('settings.memory')}
            description={user?.memory_enabled ? t('settings.memoryDescOn') : t('settings.memoryDescOff')}
            onPress={() => router.push('/settings/memory')}
          />
          <View style={styles.divider} />
          <SettingsRow
            testID="settings-personalization"
            icon="color-wand-outline"
            title={t('settings.personalization')}
            description={`${userName || t('personalization.previewUserFallback')} · ${aiName}`}
            onPress={() => router.push('/settings/personalization')}
          />
        </Card>

        <AppText variant="eyebrow" color={colors.textSecondary} style={styles.sectionLabel}>
          {t('settings.preferencesSection').toUpperCase()}
        </AppText>
        <Card padded={false} style={{ overflow: 'hidden' }}>
          <SettingsRow
            testID="settings-language"
            icon="language-outline"
            title={t('settings.language')}
            description={t('settings.languageDesc')}
            value={locale === 'id' ? 'ID' : 'EN'}
            onPress={() => router.push('/settings/language')}
          />
        </Card>

        <AppText variant="eyebrow" color={colors.textSecondary} style={styles.sectionLabel}>
          {t('settings.accountSection').toUpperCase()}
        </AppText>
        <Card padded={false} style={{ overflow: 'hidden' }}>
          <SettingsRow
            testID="settings-logout"
            icon="log-out-outline"
            title={t('settings.logout')}
            danger
            onPress={() => setLogoutOpen(true)}
          />
        </Card>

        <View style={styles.footer}>
          <ClandevLogo size={20} />
          <AppText variant="small" color={colors.textSecondary} align="center" style={{ marginTop: 10, fontSize: 12 }}>
            {t('settings.version', { version: '1.0.0' })}
          </AppText>
          <Pressable onPress={() => void Linking.openURL('https://clandev.id').catch(() => undefined)}>
            <AppText variant="small" color={colors.primaryGlow} align="center" style={{ marginTop: 3, fontSize: 12 }}>
              {t('settings.builtBy')}
            </AppText>
          </Pressable>
          <View style={styles.sessionNote}>
            <Ionicons name="lock-closed-outline" size={12} color={colors.textSecondary} />
            <AppText variant="small" color={colors.textSecondary} align="center" style={{ fontSize: 11, flex: 1 }}>
              {t('settings.sessionNote')}
            </AppText>
          </View>
        </View>
      </ScrollView>

      <ConfirmDialog
        visible={logoutOpen}
        title={t('settings.logoutTitle')}
        body={t('settings.logoutBody')}
        confirmLabel={t('settings.logout')}
        cancelLabel={t('common.cancel')}
        loading={loggingOut}
        icon="log-out-outline"
        onCancel={() => setLogoutOpen(false)}
        onConfirm={() => void confirmLogout()}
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
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 11,
  },
  googleBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  sectionLabel: {
    marginTop: 14,
    marginBottom: 6,
    marginLeft: 2,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  rowIcon: {
    width: 30,
    height: 30,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  valueChip: {
    paddingHorizontal: 7,
    height: 21,
    borderRadius: radii.pill,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  divider: {
    height: 1,
    backgroundColor: colors.borderSoft,
    marginLeft: 50,
  },
  footer: {
    alignItems: 'center',
    marginTop: 20,
    paddingBottom: 6,
  },
  sessionNote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    marginTop: 10,
    paddingHorizontal: 14,
  },
});
