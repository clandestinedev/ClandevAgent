import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from '@expo-google-fonts/inter';
import {
  JetBrainsMono_400Regular,
  JetBrainsMono_500Medium,
  JetBrainsMono_700Bold,
} from '@expo-google-fonts/jetbrains-mono';
import { DarkTheme, Stack, ThemeProvider, usePathname, useRouter, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useMemo } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ActivitySheet } from '@/components/ActivitySheet';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { ClandevMark } from '@/components/ui/Logo';
import { useI18n } from '@/i18n';
import { ActivityProvider } from '@/store/activity';
import { AuthProvider, useAuth } from '@/store/auth';
import { ToastProvider } from '@/store/toast';
import { colors } from '@/theme';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

const PROTECTED_PREFIXES = ['chat', 'history', 'drop-doc', 'code', 'document-preview', 'settings'];

function RootNavigator() {
  const { status, retrySession } = useAuth();
  const { t } = useI18n();
  const segments = useSegments();
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (status === 'loading' || status === 'offline') return;
    const first = segments[0] as string | undefined;
    const onSplash = !first || first === 'index' || pathname === '/';
    if (onSplash) return;
    const onLogin = first === 'login';
    if (status === 'unauthenticated' && !onLogin) {
      router.replace('/login');
    } else if (status === 'authenticated' && onLogin) {
      router.replace('/chat');
    }
  }, [status, segments, pathname, router]);

  if (status === 'loading' || status === 'offline') {
    // Do not mount protected screens until tokens and the session are restored,
    // otherwise their first API calls race with AuthProvider bootstrap.
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ClandevMark size={54} color={colors.text} strokeWidth={1.3} />
        {status === 'offline' ? (
          <>
            <AppText style={{ textAlign: 'center', margin: 24 }}>{t('errors.network')}</AppText>
            <Button label={t('common.retry')} onPress={retrySession} />
          </>
        ) : (
          <ActivityIndicator size="small" color={colors.primaryGlow} style={{ marginTop: 22 }} />
        )}
      </View>
    );
  }

  return (
    <>
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.bg },
          animation: 'fade',
        }}
      >
        <Stack.Screen name="index" options={{ animation: 'none' }} />
        <Stack.Screen name="login" options={{ animation: 'fade' }} />
        <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
        <Stack.Screen name="chat/[id]" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="history" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="drop-doc/[jobId]" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="document-preview" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="code/[id]" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="code/[id]/preview" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="settings/custom-ai/index" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="settings/custom-ai/edit" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="settings/memory" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="settings/personalization" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="settings/language" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="settings/custom-doc/index" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="settings/custom-doc/edit" options={{ animation: 'slide_from_right' }} />
      </Stack>
      <ActivitySheet />
    </>
  );
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    JetBrainsMono_400Regular,
    JetBrainsMono_500Medium,
    JetBrainsMono_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded) {
      SplashScreen.hideAsync().catch(() => undefined);
    }
  }, [fontsLoaded]);

  const theme = useMemo(
    () => ({
      ...DarkTheme,
      dark: true,
      colors: {
        ...DarkTheme.colors,
        primary: colors.primary,
        background: colors.bg,
        card: colors.surface,
        text: colors.text,
        border: colors.border,
        notification: colors.primary,
      },
    }),
    [],
  );

  if (!fontsLoaded) {
    return <View style={{ flex: 1, backgroundColor: colors.bg }} />;
  }

  return (
    <SafeAreaProvider>
      <ThemeProvider value={theme}>
        <StatusBar style="light" />
        <AuthProvider>
          <ToastProvider>
            <ActivityProvider>
              <RootNavigator />
            </ActivityProvider>
          </ToastProvider>
        </AuthProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
