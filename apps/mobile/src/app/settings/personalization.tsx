import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { AssistantAvatar } from '@/components/ui/Avatar';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { useI18n } from '@/i18n';
import { describeError } from '@/lib/errors';
import { useAuth } from '@/store/auth';
import { useToast } from '@/store/toast';
import { colors, radii } from '@/theme';

export default function PersonalizationScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const { user, updateProfile } = useAuth();
  const { showToast } = useToast();
  const [nickname, setNickname] = useState(user?.nickname || '');
  const [aiNickname, setAiNickname] = useState(user?.ai_nickname || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const previewUser = nickname.trim() || t('personalization.previewUserFallback');
  const previewAi = aiNickname.trim() || t('personalization.previewAiFallback');

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await updateProfile({
        nickname: nickname.trim() || null,
        ai_nickname: aiNickname.trim() || null,
      });
      showToast(t('personalization.saved'), 'success');
      router.back();
    } catch (err) {
      const message = describeError(err, t, 'personalization.loadError');
      setError(message);
      showToast(message, 'danger');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen topInset testID="personalization-screen">
      <PageHeader
        compact
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/settings'))}
        eyebrow={t('personalization.eyebrow')}
        title={t('personalization.title')}
      />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <AppText variant="small" color={colors.textSecondary} style={{ marginBottom: 9, fontSize: 12 }}>
            {t('personalization.subtitle')}
          </AppText>

          <Card style={styles.previewCard}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 8 }}>
              <Ionicons name="eye-outline" size={13} color={colors.primaryGlow} />
              <AppText variant="eyebrow" color={colors.textSecondary}>
                {t('personalization.previewLabel').toUpperCase()}
              </AppText>
            </View>

            <View style={styles.userBubble}>
              <AppText style={{ fontSize: 13.5, lineHeight: 19 }}>
                {t('personalization.previewUserGreeting', { name: previewUser })}
              </AppText>
            </View>

            <View style={styles.aiRow}>
              <AssistantAvatar size={24} />
              <View style={{ flex: 1 }}>
                <AppText variant="smallMedium" style={{ fontSize: 12 }}>
                  {previewAi}
                </AppText>
                <View style={styles.aiBubble}>
                  <AppText style={{ fontSize: 13.5, lineHeight: 19 }}>
                    {t('personalization.previewAiGreeting', { user: previewUser, ai: previewAi })}
                  </AppText>
                </View>
              </View>
            </View>
          </Card>

          <View style={{ gap: 10, marginTop: 12 }}>
            <Input
              testID="nickname-input"
              label={t('personalization.userLabel')}
              placeholder={t('personalization.userPlaceholder')}
              value={nickname}
              onChangeText={(text) => {
                setNickname(text);
                if (error) setError(null);
              }}
              hint={t('personalization.userHint')}
              leftIcon="person-outline"
              maxLength={40}
              autoCapitalize="words"
            />
            <Input
              testID="ai-nickname-input"
              label={t('personalization.aiLabel')}
              placeholder={t('personalization.aiPlaceholder')}
              value={aiNickname}
              onChangeText={(text) => {
                setAiNickname(text);
                if (error) setError(null);
              }}
              hint={t('personalization.aiHint')}
              leftIcon="sparkles-outline"
              maxLength={40}
              autoCapitalize="words"
            />
          </View>

          {error ? (
            <View style={styles.errorBox}>
              <Ionicons name="alert-circle-outline" size={14} color={colors.danger} />
              <AppText variant="small" color={colors.danger} style={{ flex: 1 }}>
                {error}
              </AppText>
            </View>
          ) : null}

          <View style={styles.noteRow}>
            <Ionicons name="information-circle-outline" size={14} color={colors.textSecondary} />
            <AppText variant="small" color={colors.textSecondary} style={{ flex: 1, fontSize: 12 }}>
              {t('personalization.note')}
            </AppText>
          </View>

          <Button
            testID="save-personalization-button"
            label={saving ? t('common.saving') : t('personalization.save')}
            icon="save-outline"
            loading={saving}
            onPress={() => void save()}
            fullWidth
            style={{ marginTop: 12 }}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: {
    paddingHorizontal: 16,
    paddingTop: 2,
    paddingBottom: 24,
  },
  previewCard: {
    padding: 10,
  },
  userBubble: {
    alignSelf: 'flex-end',
    maxWidth: '86%',
    backgroundColor: 'rgba(139, 92, 246, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(139, 92, 246, 0.36)',
    borderRadius: radii.md,
    borderBottomRightRadius: 5,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  aiRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginTop: 10,
  },
  aiBubble: {
    marginTop: 4,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    borderTopLeftRadius: 5,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    marginTop: 10,
    padding: 9,
    borderRadius: radii.sm,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
  },
  noteRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    marginTop: 10,
    paddingHorizontal: 2,
  },
});
