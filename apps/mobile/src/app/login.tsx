import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, type TextInput } from 'react-native';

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

type Mode = 'login' | 'register' | 'otp';

export default function LoginScreen() {
  const { t } = useI18n();
  const { signInWithEmailCode, signInWithPassword, signUpWithEmailCode } = useAuth();
  const [mode, setMode] = useState<Mode>('login');
  const [codeStep, setCodeStep] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const passwordInput = useRef<React.ComponentRef<typeof TextInput>>(null);
  const confirmInput = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [showPassword, setShowPassword] = useState(false);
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

  const switchMode = (next: Mode) => {
    if (busy) return;
    setMode(next);
    setCodeStep(false);
    setCode('');
    setError(null);
    setCooldown(0);
    setShowPassword(false);
    setPassword('');
    setConfirmation('');
  };

  const cleanEmail = () => email.trim().toLowerCase();

  const validateEmail = (): string | null => {
    const value = cleanEmail();
    if (!EMAIL_PATTERN.test(value)) {
      setError(t('login.invalidEmail'));
      return null;
    }
    return value;
  };

  const validatePassword = (): boolean => {
    if (!password) {
      setError(t('login.invalidPassword'));
      return false;
    }
    if (mode === 'register') {
      if (password.length < 8 || password.length > 128 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
        setError(t('login.weakPassword'));
        return false;
      }
      if (password !== confirmation) {
        setError(t('login.passwordMismatch'));
        confirmInput.current?.focus();
        return false;
      }
    }
    return true;
  };

  const handlePasswordLogin = async () => {
    if (busy) return;
    const value = validateEmail();
    if (!value || !validatePassword()) return;
    setBusy(true);
    setError(null);
    try {
      await signInWithPassword(value, password);
    } catch (err) {
      setError(describeError(err, t, 'login.authFailed'));
      setBusy(false);
    }
  };

  const handleRequestCode = async (resend = false) => {
    if (busy || (resend && cooldown > 0)) return;
    const value = validateEmail();
    if (!value) return;
    if (mode === 'register' && !validatePassword()) return;
    setBusy(true);
    setError(null);
    try {
      const result =
        mode === 'register'
          ? await authApi.requestRegistrationCode(value, password)
          : await authApi.requestEmailCode(value);
      setEmail(value);
      setCodeStep(true);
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
      if (mode === 'register') {
        await signUpWithEmailCode(cleanEmail(), cleanCode);
      } else {
        await signInWithEmailCode(cleanEmail(), cleanCode);
      }
    } catch (err) {
      setError(describeError(err, t, 'login.authFailed'));
      setBusy(false);
    }
  };

  const handleChangeEmail = () => {
    setCodeStep(false);
    setCode('');
    setError(null);
    setCooldown(0);
  };

  const expiryMinutes = Math.max(1, Math.round(expiresIn / 60));

  const header = (() => {
    if (mode === 'login') {
      return {
        icon: 'log-in-outline' as const,
        title: t('login.loginTitle'),
        desc: t('login.loginDesc'),
      };
    }
    if (mode === 'register') {
      return codeStep
        ? {
            icon: 'keypad-outline' as const,
            title: t('login.registerCodeTitle'),
            desc: t('login.registerCodeSent', { email }),
          }
        : {
            icon: 'person-add-outline' as const,
            title: t('login.registerTitle'),
            desc: t('login.registerDesc'),
          };
    }
    return codeStep
      ? {
          icon: 'keypad-outline' as const,
          title: t('login.otpCodeTitle'),
          desc: t('login.otpCodeSent', { email }),
        }
      : {
          icon: 'mail-outline' as const,
          title: t('login.otpTitle'),
          desc: t('login.otpDesc'),
        };
  })();

  const renderEmailField = () => (
    <Input
      testID={
        mode === 'register' ? 'register-email-input' : mode === 'otp' ? 'otp-email-input' : 'login-email-input'
      }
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
      returnKeyType={mode === 'otp' ? 'done' : 'next'}
      onSubmitEditing={() => mode === 'otp' ? void handleRequestCode() : passwordInput.current?.focus()}
      editable={!busy}
    />
  );

  const renderPasswordField = () => (
    <Input
      testID={mode === 'register' ? 'register-password-input' : 'login-password-input'}
      ref={passwordInput}
      label={t('login.passwordLabel')}
      leftIcon="lock-closed-outline"
      placeholder={t('login.passwordPlaceholder')}
      value={password}
      onChangeText={(value) => {
        setPassword(value);
        if (error) setError(null);
      }}
      secureTextEntry={!showPassword}
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete={mode === 'register' ? 'new-password' : 'password'}
      textContentType={mode === 'register' ? 'newPassword' : 'password'}
      returnKeyType={mode === 'register' ? 'next' : 'done'}
      onSubmitEditing={() => {
        if (mode === 'register') confirmInput.current?.focus();
        else void handlePasswordLogin();
      }}
      editable={!busy}
      hint={mode === 'register' ? t('login.passwordHint') : undefined}
      rightElement={
        <Pressable
          testID="login-toggle-password"
          accessibilityRole="button"
          accessibilityLabel={showPassword ? t('login.hidePassword') : t('login.showPassword')}
          onPress={() => setShowPassword((value) => !value)}
          hitSlop={8}
        >
          <Ionicons
            name={showPassword ? 'eye-off-outline' : 'eye-outline'}
            size={18}
            color={colors.textSecondary}
          />
        </Pressable>
      }
    />
  );

  const renderCodeField = () => (
    <Input
      testID={mode === 'register' ? 'register-code-input' : 'login-code-input'}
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
      inputStyle={styles.codeInput}
    />
  );

  const renderCodeActions = () => (
    <View style={styles.codeActions}>
      <Pressable
        testID={mode === 'register' ? 'register-resend-button' : 'login-resend-button'}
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
        testID={mode === 'register' ? 'register-change-email-button' : 'login-change-email-button'}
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
  );

  const renderLinks = (primaryTestID: string, primaryLabel: string, onPrimary: () => void, primaryAccent = true, secondary?: { testID: string; label: string; onPress: () => void }) => (
    <View style={styles.linkRow}>
      <Pressable
        testID={primaryTestID}
        accessibilityRole="button"
        disabled={busy}
        onPress={onPrimary}
        hitSlop={6}
      >
        <AppText variant="smallMedium" color={primaryAccent ? colors.primaryGlow : colors.textSecondary}>
          {primaryLabel}
        </AppText>
      </Pressable>
      {secondary ? (
        <Pressable
          testID={secondary.testID}
          accessibilityRole="button"
          disabled={busy}
          onPress={secondary.onPress}
          hitSlop={6}
        >
          <AppText variant="smallMedium" color={colors.textSecondary}>
            {secondary.label}
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );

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
          <View style={styles.formHeader}>
            <View style={styles.stepIcon}>
              <Ionicons name={header.icon} size={18} color={colors.primaryGlow} />
            </View>
            <View style={{ flex: 1 }}>
              <AppText variant="h3">{header.title}</AppText>
              <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 2 }}>
                {header.desc}
              </AppText>
            </View>
          </View>

          {mode === 'login' ? (
            <>
              {renderEmailField()}
              {renderPasswordField()}
              <Button
                testID="login-submit-button"
                label={busy ? t('login.loggingIn') : t('login.loginCta')}
                icon="log-in-outline"
                fullWidth
                size="lg"
                loading={busy}
                onPress={() => void handlePasswordLogin()}
              />
              {renderLinks(
                'login-go-register-button',
                t('login.goRegister'),
                () => switchMode('register'),
                true,
                {
                  testID: 'login-go-otp-button',
                  label: t('login.goOtp'),
                  onPress: () => switchMode('otp'),
                },
              )}
            </>
          ) : null}

          {mode === 'register' && !codeStep ? (
            <>
              {renderEmailField()}
              {renderPasswordField()}
              <Input
                ref={confirmInput}
                testID="register-confirm-password-input"
                label={t('login.confirmPassword')}
                leftIcon="lock-closed-outline"
                value={confirmation}
                autoCapitalize="none"
                autoComplete="new-password"
                secureTextEntry={!showPassword}
                autoCorrect={false}
                editable={!busy}
                error={error === t('login.passwordMismatch') ? error : null}
                onChangeText={text => { setConfirmation(text); setError(null); }}
                returnKeyType="done"
                onSubmitEditing={() => void handleRequestCode()}
              />
              <Button
                testID="register-request-code-button"
                label={busy ? t('login.sendingCode') : t('login.registerCta')}
                icon="mail-outline"
                fullWidth
                size="lg"
                loading={busy}
                onPress={() => void handleRequestCode()}
              />
              {renderLinks('register-go-login-button', t('login.goLogin'), () => switchMode('login'))}
            </>
          ) : null}

          {mode === 'register' && codeStep ? (
            <>
              {renderCodeField()}
              <Button
                testID="register-verify-button"
                label={busy ? t('login.registerVerifying') : t('login.registerVerifyCta')}
                icon="checkmark-circle-outline"
                fullWidth
                size="lg"
                loading={busy}
                onPress={() => void handleVerify()}
              />
              {renderCodeActions()}
              <AppText variant="small" color={colors.textSecondary} align="center" style={styles.formNote}>
                {t('login.codeExpiryNote', { minutes: expiryMinutes })}
              </AppText>
              {renderLinks('register-back-login-button', t('login.goLogin'), () => switchMode('login'))}
            </>
          ) : null}

          {mode === 'otp' && !codeStep ? (
            <>
              {renderEmailField()}
              <Button
                testID="otp-request-code-button"
                label={busy ? t('login.sendingCode') : t('login.otpCta')}
                icon="arrow-forward"
                fullWidth
                size="lg"
                loading={busy}
                onPress={() => void handleRequestCode()}
              />
              {renderLinks(
                'otp-go-login-button',
                t('login.goLogin'),
                () => switchMode('login'),
                true,
                {
                  testID: 'otp-go-register-button',
                  label: t('login.goRegister'),
                  onPress: () => switchMode('register'),
                },
              )}
            </>
          ) : null}

          {mode === 'otp' && codeStep ? (
            <>
              {renderCodeField()}
              <Button
                testID="login-verify-button"
                label={busy ? t('login.verifying') : t('login.otpVerifyCta')}
                icon="log-in-outline"
                fullWidth
                size="lg"
                loading={busy}
                onPress={() => void handleVerify()}
              />
              {renderCodeActions()}
              <AppText variant="small" color={colors.textSecondary} align="center" style={styles.formNote}>
                {t('login.codeExpiryNote', { minutes: expiryMinutes })}
              </AppText>
              {renderLinks('otp-back-login-button', t('login.goLogin'), () => switchMode('login'))}
            </>
          ) : null}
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
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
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
