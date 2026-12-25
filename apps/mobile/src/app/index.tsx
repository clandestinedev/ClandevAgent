import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { Redirect } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { ClandevMark } from '@/components/ui/Logo';
import { Shimmer } from '@/components/ui/Shimmer';
import { useI18n } from '@/i18n';
import { useAuth } from '@/store/auth';
import { colors, fonts, radii, shadows } from '@/theme';

const MIN_SPLASH_MS = 1400;

export default function SplashGate() {
  const { status } = useAuth();
  const { t } = useI18n();
  const [minElapsed, setMinElapsed] = useState(false);
  const logoAnim = useRef(new Animated.Value(0)).current;
  const textAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const timer = setTimeout(() => setMinElapsed(true), MIN_SPLASH_MS);
    Animated.sequence([
      Animated.timing(logoAnim, {
        toValue: 1,
        duration: 450,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(textAnim, {
        toValue: 1,
        duration: 360,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
    return () => clearTimeout(timer);
  }, [logoAnim, textAnim]);

  if (status !== 'loading' && minElapsed) {
    return <Redirect href={status === 'authenticated' ? '/chat' : '/login'} />;
  }

  return (
    <View style={styles.root} testID="splash-screen">
      <View style={styles.ambientOuter} pointerEvents="none" />
      <View style={styles.center}>
        <Animated.View
          style={{
            opacity: logoAnim,
            transform: [
              { scale: logoAnim.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] }) },
            ],
          }}
        >
          <View style={[styles.logoTile, shadows.glow]}>
            <ClandevMark size={48} color={colors.text} strokeWidth={1.2} />
            <View style={styles.spark} />
          </View>
        </Animated.View>
        <Animated.View style={{ alignItems: 'center', opacity: textAnim, marginTop: 18 }}>
          <AppText style={styles.wordmark}>CLANDEV</AppText>
          <View style={styles.agentRow}>
            <View style={styles.agentLine} />
            <AppText style={styles.agentText}>AGENT</AppText>
            <View style={styles.agentLine} />
          </View>
          <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 10, fontSize: 12 }}>
            {t('app.tagline')}
          </AppText>
        </Animated.View>
      </View>

      <View style={styles.footer}>
        <Shimmer height={2.5} width={112} />
        <View style={styles.footerRow}>
          <Ionicons name="lock-closed-outline" size={13} color={colors.textSecondary} />
          <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 12 }}>
            {t('splash.loading')}
          </AppText>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ambientOuter: {
    position: 'absolute',
    width: 320,
    height: 320,
    borderRadius: 160,
    backgroundColor: 'rgba(139, 92, 246, 0.08)',
    transform: [{ translateY: -60 }],
  },
  center: {
    alignItems: 'center',
    paddingHorizontal: 24,
  },
  logoTile: {
    width: 88,
    height: 88,
    borderRadius: 26,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  spark: {
    position: 'absolute',
    top: 11,
    right: 11,
    width: 6,
    height: 6,
    borderRadius: 4,
    backgroundColor: colors.primaryGlow,
  },
  wordmark: {
    fontFamily: fonts.semibold,
    fontSize: 22,
    lineHeight: 27,
    letterSpacing: 5.5,
    color: colors.text,
    marginLeft: 6,
  },
  agentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 5,
  },
  agentLine: {
    width: 18,
    height: 1,
    backgroundColor: colors.primaryBorder,
  },
  agentText: {
    fontFamily: fonts.monoMedium,
    fontSize: 9,
    lineHeight: 13,
    letterSpacing: 3.5,
    color: colors.primaryGlow,
    marginLeft: 4,
  },
  footer: {
    position: 'absolute',
    bottom: 46,
    alignItems: 'center',
    gap: 11,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  hiddenGradient: {
    height: 0,
    width: 0,
  },
});
