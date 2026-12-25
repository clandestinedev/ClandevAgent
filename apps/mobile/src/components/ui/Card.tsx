import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { colors, fonts, radii } from '@/theme';

import { AppText } from './AppText';

type Tone = 'primary' | 'neutral' | 'success' | 'warning' | 'danger' | 'info';

const TONES: Record<Tone, { bg: string; fg: string; border: string }> = {
  primary: { bg: colors.primarySoft, fg: colors.primaryGlow, border: colors.primaryBorder },
  neutral: { bg: colors.elevated, fg: colors.textSecondary, border: colors.border },
  success: { bg: colors.successSoft, fg: colors.success, border: 'rgba(110,231,183,0.3)' },
  warning: { bg: colors.warningSoft, fg: colors.warning, border: 'rgba(251,191,107,0.3)' },
  danger: { bg: colors.dangerSoft, fg: colors.danger, border: 'rgba(248,113,113,0.3)' },
  info: { bg: colors.infoSoft, fg: colors.info, border: 'rgba(147,197,253,0.3)' },
};

export function Badge({
  label,
  tone = 'primary',
  icon,
  style,
  compact = false,
}: {
  label: string;
  tone?: Tone;
  icon?: keyof typeof Ionicons.glyphMap;
  style?: StyleProp<ViewStyle>;
  compact?: boolean;
}) {
  const palette = TONES[tone];
  return (
    <View
      style={[
        styles.badge,
        compact && styles.compact,
        { backgroundColor: palette.bg, borderColor: palette.border },
        style,
      ]}
    >
      {icon ? <Ionicons name={icon} size={compact ? 10 : 12} color={palette.fg} /> : null}
      <AppText
        style={{
          color: palette.fg,
          fontFamily: fonts.medium,
          fontSize: compact ? 10 : 11,
          lineHeight: compact ? 13 : 15,
          letterSpacing: 0.1,
        }}
        numberOfLines={1}
        maxFontSizeMultiplier={1.3}
      >
        {label}
      </AppText>
    </View>
  );
}

export function Card({
  children,
  style,
  elevated = false,
  padded = true,
  testID,
}: {
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  elevated?: boolean;
  padded?: boolean;
  testID?: string;
}) {
  return (
    <View
      testID={testID}
      style={[
        styles.card,
        padded && styles.padded,
        elevated && { backgroundColor: colors.elevated, borderColor: colors.border },
        style,
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.pill,
    borderWidth: 1,
    alignSelf: 'flex-start',
  },
  compact: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  padded: {
    padding: 13,
  },
});
