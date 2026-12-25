import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { colors, layout, radii } from '@/theme';

import { AppText } from './AppText';

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  right,
  onBack,
  compact = false,
  style,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  onBack?: () => void;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.wrap, compact && styles.wrapCompact, style]}>
      {onBack ? (
        <View style={styles.backRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={onBack}
            hitSlop={8}
            style={({ pressed }) => [styles.backBtn, pressed && { opacity: 0.7 }]}
          >
            <Ionicons name="chevron-back" size={20} color={colors.text} />
          </Pressable>
          <View style={{ flex: 1 }}>
            {eyebrow ? (
              <AppText variant="eyebrow" color={colors.primaryGlow}>
                {eyebrow}
              </AppText>
            ) : null}
            <AppText variant="h2" numberOfLines={1} style={{ marginTop: eyebrow ? 3 : 0 }}>
              {title}
            </AppText>
          </View>
          {right ? <View style={styles.right}>{right}</View> : null}
        </View>
      ) : (
        <>
          <View style={styles.topRow}>
            <View style={{ flex: 1 }}>
              {eyebrow ? (
                <AppText variant="eyebrow" color={colors.primaryGlow}>
                  {eyebrow}
                </AppText>
              ) : null}
              <AppText variant="h1" style={{ marginTop: 3 }}>
                {title}
              </AppText>
            </View>
            {right ? <View style={styles.right}>{right}</View> : null}
          </View>
          {subtitle ? (
            <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 4, fontSize: 13 }}>
              {subtitle}
            </AppText>
          ) : null}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    paddingHorizontal: layout.contentPadding,
    paddingTop: 9,
    paddingBottom: 9,
  },
  wrapCompact: {
    paddingTop: 4,
    paddingBottom: 4,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 12,
  },
  backRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 40,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});
