import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { ClandevLogo, ClandevMark } from '@/components/ui/Logo';
import { ScreenScroll } from '@/components/ui/Screen';
import { useI18n } from '@/i18n';
import { authApi } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { useAuth } from '@/store/auth';
import { colors, fonts, radii, shadows } from '@/theme';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function LoginScreen() {
  const { t } = useI18n();
  const { signInWithEmailCode } = useAuth();
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [expiresIn, setExpiresIn] = useState(600);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const handleRequestCode = async (resend = false) => {
    if (busy || (resend && cooldown > 0)) return;
    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setError(t('login.invalidEmail'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await authApi.requestEmailCode(cleanEmail);
      setEmail(cleanEmail);
      setStep('code');
      setCode('');
      setExpiresIn(result.expires_in || 600);
      setCooldown(result.resend_after ?? 60);
    } catch (err) {
      setError(describeError(err, t, 'login.authFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleVerify = async () => {
    if (busy) return;
    const cleanCode = code.trim();
    if (cleanCode.length !== 6) {
      setError(t('login.invalidCode'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await signInWithEmailCode(email.trim().toLowerCase(), cleanCode);
    } catch (err) {
      setError(describeError(err, t, 'login.authFailed'));
      setBusy(false);
    }
  };

  const handleChangeEmail = () => {
    setStep('email');
    setCode('');
    setError(null);
    setCooldown(0);
  };

  const expiryMinutes = Math.max(1, Math.round(expiresIn / 60));

  return (
    <ScreenScroll topInset bottomInset contentContainerStyle={styles.scroll} testID="login-screen">
      <View style={styles.topBar}>
        <ClandevLogo size={23} subtitle="AGENT" />
        <View style={styles.siteChip}>
          <View style={styles.onlineDot} />
          <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10.5 }}>
            clandev.id
          </AppText>
        </View>
      </View>

      <View style={styles.hero}>
        <View style={[styles.heroTile, shadows.glow]}>
          <ClandevMark size={44} color={colors.text} strokeWidth={1.2} />
          <View style={styles.heroSpark} />
        </View>
        <AppText variant="eyebrow" color={colors.primaryGlow} style={{ marginTop: 16, letterSpacing: 1.8 }}>
          {t('login.eyebrow')}
        </AppText>
        <AppText variant="display" align="center" style={{ marginTop: 8 }}>
          {t('login.title')}
        </AppText>
        <AppText variant="small" color={colors.textSecondary} align="center" style={{ marginTop: 7, maxWidth: 300, fontSize: 13 }}>
          {t('login.subtitle')}
        </AppText>
      </View>

      <View style={styles.actions}>
        {error ? (
          <View style={styles.errorBox} testID="login-error">
            <Ionicons name="alert-circle-outline" size={17} color={colors.danger} />
            <AppText variant="small" color={colors.danger} style={{ flex: 1 }}>
              {error}
            </AppText>
          </View>
        ) : null}

        <View style={styles.formCard}>
          {step === 'email' ? (
            <>
              <View style={styles.formHeader}>
                <View style={styles.stepIcon}>
                  <Ionicons name="mail-outline" size={18} color={colors.primaryGlow} />
                </View>
                <View style={{ flex: 1 }}>
                  <AppText variant="h3">{t('login.emailTitle')}</AppText>
                  <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 2 }}>
                    {t('login.emailDesc')}
                  </AppText>
                </View>
              </View>

              <Input
                testID="login-email-input"
                label={t('login.emailLabel')}
                leftIcon="mail-outline"
                placeholder={t('login.emailPlaceholder')}
                value={email}
                onChangeText={(value) => {
                  setEmail(value);
                  if (error) setError(null);
                }}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                textContentType="emailAddress"
                keyboardType="email-address"
                returnKeyType="send"
                onSubmitEditing={() => void handleRequestCode()}
                editable={!busy}
              />

              <Button
                testID="login-request-code-button"
                label={busy ? t('login.sendingCode') : t('login.gmailCta')}
                icon="arrow-forward"
                fullWidth
                size="lg"
                loading={busy}
                onPress={() => void handleRequestCode()}
              />

              <AppText variant="small" color={colors.textSecondary} align="center" style={styles.formNote}>
                {t('login.gmailOnlyNote')}
              </AppText>
            </>
          ) : (
            <>
              <View style={styles.formHeader}>
                <View style={styles.stepIcon}>
                  <Ionicons name="keypad-outline" size={18} color={colors.primaryGlow} />
                </View>
                <View style={{ flex: 1 }}>
                  <AppText variant="h3">{t('login.codeTitle')}</AppText>
                  <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 2 }}>
                    {t('login.codeSent', { email })}
                  </AppText>
                </View>
              </View>

              <Input
                testID="login-code-input"
                label={t('login.codeLabel')}
                placeholder={t('login.codePlaceholder')}
                value={code}
                onChangeText={(value) => {
                  setCode(value.replace(/\D/g, '').slice(0, 6));
                  if (error) setError(null);
                }}
                keyboardType="number-pad"
                inputMode="numeric"
                maxLength={6}
                autoComplete="one-time-code"
                textContentType="oneTimeCode"
                returnKeyType="done"
                onSubmitEditing={() => void handleVerify()}
                editable={!busy}
                autoFocus
                inputStyle={styles.codeInput}
              />

              <Button
                testID="login-verify-button"
                label={busy ? t('login.verifying') : t('login.verifyCta')}
                icon="log-in-outline"
                fullWidth
                size="lg"
                loading={busy}
                onPress={() => void handleVerify()}
              />

              <View style={styles.codeActions}>
                <Pressable
                  testID="login-resend-button"
                  accessibilityRole="button"
                  accessibilityState={{ disabled: busy || cooldown > 0 }}
                  disabled={busy || cooldown > 0}
                  onPress={() => void handleRequestCode(true)}
                  hitSlop={6}
                >
                  <AppText
                    variant="smallMedium"
                    color={cooldown > 0 ? colors.textSecondary : colors.primaryGlow}
                    style={{ opacity: cooldown > 0 ? 0.75 : 1 }}
                  >
                    {cooldown > 0 ? t('login.resendIn', { seconds: cooldown }) : t('login.resendCta')}
                  </AppText>
                </Pressable>
                <Pressable
                  testID="login-change-email-button"
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={handleChangeEmail}
                  hitSlop={6}
                >
                  <AppText variant="smallMedium" color={colors.textSecondary}>
                    {t('login.changeEmail')}
                  </AppText>
                </Pressable>
              </View>

              <AppText variant="small" color={colors.textSecondary} align="center" style={styles.formNote}>
                {t('login.codeExpiryNote', { minutes: expiryMinutes })}
              </AppText>
            </>
          )}
        </View>

        <View style={styles.securityRow}>
          <Ionicons name="shield-checkmark-outline" size={15} color={colors.textSecondary} />
          <AppText variant="small" color={colors.textSecondary} style={{ flex: 1, fontSize: 12 }}>
            {t('login.securityNote')}
          </AppText>
        </View>
        <AppText variant="small" color={colors.textSecondary} align="center" style={{ fontSize: 11.5, opacity: 0.8 }}>
          {t('login.tagline')}
        </AppText>
      </View>
    </ScreenScroll>
  );
}

const styles = StyleSheet.create({
  scroll: {
    paddingHorizontal: 18,
    paddingTop: 8,
    paddingBottom: 16,
    justifyContent: 'space-between',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  siteChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    height: 26,
    borderRadius: radii.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  onlineDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.primaryGlow,
  },
  hero: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 12,
  },
  heroTile: {
    width: 78,
    height: 78,
    borderRadius: 24,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroSpark: {
    position: 'absolute',
    top: 11,
    right: 11,
    width: 6,
    height: 6,
    borderRadius: 4,
    backgroundColor: colors.primaryGlow,
  },
  actions: {
    gap: 10,
    paddingTop: 4,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 11,
    borderRadius: radii.sm,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
  },
  formCard: {
    gap: 12,
    padding: 14,
    borderRadius: radii.xl,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  formHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  stepIcon: {
    width: 34,
    height: 34,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  codeInput: {
    fontFamily: fonts.monoBold,
    fontSize: 24,
    lineHeight: 30,
    letterSpacing: 8,
    textAlign: 'center',
  },
  codeActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  formNote: {
    fontSize: 11.5,
    lineHeight: 16,
    opacity: 0.9,
  },
  securityRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginTop: 2,
    paddingHorizontal: 6,
  },
});
