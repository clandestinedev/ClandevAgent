import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { useI18n } from '@/i18n';
import { describeError } from '@/lib/errors';
import { useAuth } from '@/store/auth';
import { useToast } from '@/store/toast';
import { colors, fonts, radii } from '@/theme';
import type { Locale } from '@/types/api';

const OPTIONS: { code: Locale; labelKey: string; nativeKey: string; descKey: string; badge: string }[] = [
  { code: 'id', labelKey: 'language.idLabel', nativeKey: 'language.idNative', descKey: 'language.idDesc', badge: 'ID' },
  { code: 'en', labelKey: 'language.enLabel', nativeKey: 'language.enNative', descKey: 'language.enDesc', badge: 'EN' },
];

export default function LanguageScreen() {
  const { t, locale } = useI18n();
  const { setLocale } = useAuth();
  const router = useRouter();
  const { showToast } = useToast();
  const [busy, setBusy] = useState<Locale | null>(null);

  const choose = async (code: Locale) => {
    if (busy || code === locale) return;
    setBusy(code);
    try {
      await setLocale(code);
      showToast(t('language.updated'), 'success');
    } catch (err) {
      showToast(describeError(err, t, 'language.error'), 'danger');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Screen topInset testID="language-screen">
      <PageHeader
        compact
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/settings'))}
        eyebrow={t('language.eyebrow')}
        title={t('language.title')}
      />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        <AppText variant="small" color={colors.textSecondary} style={{ marginBottom: 9, fontSize: 12 }}>
          {t('language.subtitle')}
        </AppText>

        <View style={styles.listCard}>
          {OPTIONS.map((opt, index) => {
            const selected = locale === opt.code;
            const loading = busy === opt.code;
            return (
              <Pressable
                key={opt.code}
                testID={`language-option-${opt.code}`}
                accessibilityRole="radio"
                accessibilityState={{ selected, disabled: !!busy }}
                disabled={!!busy}
                onPress={() => void choose(opt.code)}
                style={({ pressed }) => [
                  styles.option,
                  index > 0 && styles.optionDivider,
                  selected && styles.optionSelected,
                  pressed && { opacity: 0.82 },
                ]}
              >
                <View style={[styles.langBadge, selected && { backgroundColor: colors.primary, borderColor: colors.primary }]}>
                  <AppText style={{ fontFamily: fonts.monoBold, fontSize: 11.5, color: selected ? colors.white : colors.textSecondary }}>
                    {opt.badge}
                  </AppText>
                </View>
                <View style={{ flex: 1 }}>
                  <AppText variant="bodyMedium" style={{ fontSize: 14 }}>
                    {t(opt.labelKey)}
                  </AppText>
                  <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 1, fontSize: 12 }}>
                    {t(opt.descKey)}
                  </AppText>
                </View>
                <Ionicons
                  name={loading ? 'sync-outline' : selected ? 'checkmark-circle' : 'ellipse-outline'}
                  size={19}
                  color={selected ? colors.primaryGlow : colors.textSecondary}
                />
              </Pressable>
            );
          })}
        </View>

        <View style={styles.noteRow}>
          <Ionicons name="flash-outline" size={13} color={colors.textSecondary} />
          <AppText variant="small" color={colors.textSecondary} style={{ flex: 1, fontSize: 12 }}>
            {t('language.appliesInstantly')}
          </AppText>
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: {
    paddingHorizontal: 16,
    paddingTop: 2,
    paddingBottom: 24,
  },
  listCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 10,
    paddingVertical: 9,
    backgroundColor: colors.surface,
  },
  optionDivider: {
    borderTopWidth: 1,
    borderTopColor: colors.borderSoft,
  },
  optionSelected: {
    backgroundColor: colors.primarySofter,
  },
  langBadge: {
    width: 32,
    height: 32,
    borderRadius: radii.sm,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  noteRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    marginTop: 10,
    paddingHorizontal: 2,
  },
});
