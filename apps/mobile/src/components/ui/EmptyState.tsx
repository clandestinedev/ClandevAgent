import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { colors, radii } from '@/theme';

import { AppText } from './AppText';

export function EmptyState({
  icon = 'sparkles-outline',
  title,
  body,
  action,
  style,
  compact = false,
}: {
  icon?: keyof typeof Ionicons.glyphMap;
  title: string;
  body?: string;
  action?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  compact?: boolean;
}) {
  return (
    <View style={[styles.wrap, compact && { paddingVertical: 24 }, style]}>
      <View style={styles.iconWrap}>
        <Ionicons name={icon} size={20} color={colors.primaryGlow} />
      </View>
      <AppText variant="h3" align="center" style={{ marginTop: 10 }}>
        {title}
      </AppText>
      {body ? (
        <AppText
          variant="small"
          color={colors.textSecondary}
          align="center"
          style={{ marginTop: 4, maxWidth: 300 }}
        >
          {body}
        </AppText>
      ) : null}
      {action ? <View style={{ marginTop: 12, alignSelf: 'stretch' }}>{action}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 24,
    paddingHorizontal: 16,
  },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
});
