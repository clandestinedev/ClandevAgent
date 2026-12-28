import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { colors, fonts, radii, shadows } from '@/theme';

import { AppText } from './AppText';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'soft' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: keyof typeof Ionicons.glyphMap;
  iconRight?: keyof typeof Ionicons.glyphMap;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const HEIGHT: Record<ButtonSize, number> = { sm: 36, md: 44, lg: 46 };
const FONT: Record<ButtonSize, number> = { sm: 12.5, md: 14, lg: 14.5 };

export function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'md',
  icon,
  iconRight,
  loading = false,
  disabled = false,
  fullWidth = false,
  style,
  testID,
}: ButtonProps) {
  const isDisabled = disabled || loading;
  const palette = PALETTES[variant];
  const iconSize = size === 'sm' ? 14 : 16;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      disabled={isDisabled}
      onPress={onPress}
      hitSlop={size === 'sm' ? 4 : 2}
      style={({ pressed }) => [
        styles.base,
        { minHeight: HEIGHT[size], opacity: isDisabled ? 0.5 : pressed ? 0.86 : 1 },
        variant === 'primary' && shadows.glow,
        { backgroundColor: palette.bg, borderColor: palette.border },
        fullWidth && styles.full,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={palette.fg} />
      ) : icon ? (
        <Ionicons name={icon} size={iconSize} color={palette.fg} />
      ) : null}
      <AppText
        maxFontSizeMultiplier={1.45}
        style={{
          color: palette.fg,
          fontFamily: fonts.semibold,
          fontSize: FONT[size],
          lineHeight: FONT[size] + 4,
        }}
        numberOfLines={1}
      >
        {label}
      </AppText>
      {iconRight && !loading ? <Ionicons name={iconRight} size={iconSize} color={palette.fg} /> : null}
    </Pressable>
  );
}

const PALETTES: Record<ButtonVariant, { bg: string; fg: string; border: string }> = {
  primary: { bg: colors.primary, fg: colors.white, border: colors.primary },
  secondary: { bg: colors.elevated, fg: colors.text, border: colors.border },
  ghost: { bg: 'transparent', fg: colors.textSecondary, border: 'transparent' },
  soft: { bg: colors.primarySoft, fg: colors.primaryGlow, border: colors.primaryBorder },
  danger: { bg: colors.dangerSoft, fg: colors.danger, border: 'rgba(248,113,113,0.35)' },
};

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 14,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  full: {
    width: '100%',
  },
});

export function IconButton({
  icon,
  onPress,
  size = 36,
  iconSize,
  color = colors.text,
  variant = 'surface',
  disabled = false,
  accessibilityLabel,
  badge,
  testID,
  style,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  onPress?: () => void;
  size?: number;
  iconSize?: number;
  color?: string;
  variant?: 'surface' | 'ghost' | 'primary' | 'danger';
  disabled?: boolean;
  accessibilityLabel?: string;
  badge?: number;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const bg =
    variant === 'primary'
      ? colors.primary
      : variant === 'danger'
        ? colors.dangerSoft
        : variant === 'ghost'
          ? 'transparent'
          : colors.elevated;
  const borderColor =
    variant === 'surface' ? colors.border : variant === 'danger' ? 'rgba(248,113,113,0.3)' : 'transparent';
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => [
        {
          width: size,
          height: size,
          borderRadius: radii.sm,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: bg,
          borderWidth: 1,
          borderColor,
          opacity: disabled ? 0.4 : pressed ? 0.75 : 1,
        },
        style,
      ]}
    >
      <Ionicons
        name={icon}
        size={iconSize ?? Math.round(size * 0.48)}
        color={variant === 'primary' ? colors.white : variant === 'danger' ? colors.danger : color}
      />
      {badge && badge > 0 ? (
        <View style={iconStyles.badge}>
          <AppText style={{ color: colors.white, fontFamily: fonts.bold, fontSize: 9, lineHeight: 12 }}>
            {badge > 9 ? '9+' : badge}
          </AppText>
        </View>
      ) : null}
    </Pressable>
  );
}

const iconStyles = StyleSheet.create({
  badge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: 8,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: colors.bg,
  },
});
