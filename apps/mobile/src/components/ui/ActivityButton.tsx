import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { useI18n } from '@/i18n';
import { useActivity } from '@/store/activity';
import { colors, fonts, radii } from '@/theme';

import { AppText } from './AppText';

/**
 * Header access to Agent Activity. Progressive disclosure: renders nothing when no task
 * is active, and a compact one-line pill (spinner + count) while work is running.
 */
export function ActivityButton({ compact = false }: { compact?: boolean }) {
  const { activeTasks, openActivity } = useActivity();
  const { t } = useI18n();
  const count = activeTasks.length;
  const active = count > 0;

  if (!active) return null;

  return (
    <Pressable
      testID="activity-button"
      accessibilityRole="button"
      accessibilityLabel={t('chat.viewActivity')}
      onPress={openActivity}
      style={({ pressed }) => [styles.pill, pressed && { opacity: 0.8 }]}
    >
      <ActivityIndicator size="small" color={colors.primaryGlow} style={{ transform: [{ scale: 0.65 }] }} />
      {!compact ? (
        <AppText style={{ color: colors.primaryGlow, fontFamily: fonts.medium, fontSize: 11.5, lineHeight: 15 }}>
          {t('activity.activeCount', { count })}
        </AppText>
      ) : (
        <AppText style={{ color: colors.primaryGlow, fontFamily: fonts.medium, fontSize: 11, lineHeight: 14 }}>
          {count}
        </AppText>
      )}
      <View style={styles.dot} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    height: 32,
    paddingHorizontal: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  dot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.primaryGlow,
  },
});
