import { Ionicons } from '@expo/vector-icons';
import * as Google from 'expo-auth-session/providers/google';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { ClandevLogo, ClandevMark } from '@/components/ui/Logo';
import { ScreenScroll } from '@/components/ui/Screen';
import { useI18n } from '@/i18n';
import { describeError } from '@/lib/errors';
import { useAuth } from '@/store/auth';
import { colors, fonts, radii, shadows } from '@/theme';

const WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || process.env.EXPO_PUBLIC_GOOGLE_CLIENT_ID || '';
const IOS_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID || '';
const ANDROID_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID || '';

function platformClientId(): string {
  if (Platform.OS === 'ios') return IOS_CLIENT_ID || WEB_CLIENT_ID;
  if (Platform.OS === 'android') return ANDROID_CLIENT_ID || WEB_CLIENT_ID;
  return WEB_CLIENT_ID || IOS_CLIENT_ID || ANDROID_CLIENT_ID;
}

function GoogleG({ size = 20 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <Path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <Path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <Path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </Svg>
  );
}

export default function LoginScreen() {
  const { t } = useI18n();
  const { signInWithGoogle } = useAuth();
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const configuredClient = platformClientId();
  const googleConfigured = !!configuredClient;

  const [, response, promptAsync] = Google.useIdTokenAuthRequest({
    clientId: configuredClient || 'not-configured.apps.googleusercontent.com',
    webClientId: WEB_CLIENT_ID || undefined,
    iosClientId: IOS_CLIENT_ID || undefined,
    androidClientId: ANDROID_CLIENT_ID || undefined,
    scopes: ['openid', 'email', 'profile'],
  });

  useEffect(() => {
    if (!response) return;
    if (response.type === 'success') {
      const idToken =
        (response.params as Record<string, string | undefined>)?.id_token ||
        (response as unknown as { authentication?: { idToken?: string } }).authentication?.idToken;
      if (!idToken) {
        setGoogleBusy(false);
        setError(t('login.authFailed'));
        return;
      }
      setGoogleBusy(true);
      setError(null);
      signInWithGoogle(idToken)
        .catch((err) => setError(describeError(err, t, 'login.authFailed')))
        .finally(() => setGoogleBusy(false));
    } else if (response.type === 'error') {
      setGoogleBusy(false);
      setError(t('login.authFailed'));
    } else {
      setGoogleBusy(false);
    }
  }, [response, signInWithGoogle, t]);

  const handleGoogle = async () => {
    setError(null);
    if (!googleConfigured) {
      setError(t('login.configMissing'));
      return;
    }
    setGoogleBusy(true);
    try {
      const result = await promptAsync();
      if (result.type !== 'success') setGoogleBusy(false);
    } catch (err) {
      setGoogleBusy(false);
      setError(describeError(err, t, 'login.authFailed'));
    }
  };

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
        {!googleConfigured ? (
          <View style={styles.warnBox}>
            <Ionicons name="information-circle-outline" size={17} color={colors.warning} />
            <AppText variant="small" color={colors.warning} style={{ flex: 1 }}>
              {t('login.configMissing')}
            </AppText>
          </View>
        ) : null}

        <Pressable
          testID="google-login-button"
          accessibilityRole="button"
          accessibilityLabel={t('login.googleCta')}
          disabled={googleBusy}
          onPress={() => void handleGoogle()}
          style={({ pressed }) => [
            styles.googleBtn,
            { opacity: googleBusy ? 0.7 : pressed ? 0.9 : 1 },
          ]}
        >
          {googleBusy ? (
            <ActivityIndicator size="small" color={colors.bg} />
          ) : (
            <View style={styles.googleIcon}>
              <GoogleG size={20} />
            </View>
          )}
          <AppText style={styles.googleLabel}>
            {googleBusy ? t('login.googleConnecting') : t('login.googleCta')}
          </AppText>
        </Pressable>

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
    paddingTop: 12,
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
    gap: 8,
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
  warnBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 11,
    borderRadius: radii.sm,
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: 'rgba(251,191,107,0.3)',
  },
  googleBtn: {
    height: 48,
    borderRadius: radii.md,
    backgroundColor: colors.text,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 11,
    paddingHorizontal: 14,
  },
  googleIcon: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  googleLabel: {
    color: '#111116',
    fontFamily: fonts.semibold,
    fontSize: 14.5,
    lineHeight: 19,
  },
  securityRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginTop: 4,
    paddingHorizontal: 6,
  },
});
