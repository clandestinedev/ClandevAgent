import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Shimmer } from '@/components/ui/Shimmer';
import { agentStatusLabel, formatDuration } from '@/components/code/CodeActivitySheet';
import { useI18n } from '@/i18n';
import { colors, fonts, radii } from '@/theme';
import type { CodeAgentRun } from '@/types/api';

/**
 * Collapsed Agent Activity: a single compact line shown only while a run is active or
 * waiting for approval. Tapping opens the full detail sheet; Stop stays one tap away.
 * When no work is active/needed, this renders nothing (progressive disclosure).
 */
export function CodeActivityBar({
  run,
  elapsedMs,
  active,
  stopping,
  onOpen,
  onStop,
}: {
  run: CodeAgentRun | null;
  elapsedMs: number;
  isAgentMode?: boolean;
  active: boolean;
  stopping: boolean;
  onOpen: () => void;
  onStop: () => void;
}) {
  const { t } = useI18n();
  if (!run) return null;
  const running = active || run.status === 'queued' || run.status === 'running';
  const waiting = run.status === 'waiting_approval';
  if (!running && !waiting) return null;

  const status = waiting ? t('code.agent.waitingApproval') : agentStatusLabel(run, t);
  const tint = waiting ? colors.warning : colors.primaryGlow;

  return (
    <View style={[styles.wrap, waiting && styles.wrapWaiting]} testID="code-activity-compact">
      <Pressable
        testID="code-activity-bar"
        accessibilityRole="button"
        accessibilityLabel={t('code.agent.openPanel')}
        onPress={onOpen}
        style={({ pressed }) => [styles.main, pressed && { opacity: 0.8 }]}
      >
        <View style={styles.icon}>
          {running ? (
            <ActivityIndicator size="small" color={colors.primaryGlow} style={{ transform: [{ scale: 0.65 }] }} />
          ) : (
            <Ionicons name="time-outline" size={15} color={tint} />
          )}
        </View>
        <AppText style={[styles.status, { color: tint }]} numberOfLines={1}>
          {status}
        </AppText>
        {run.status !== 'queued' || elapsedMs > 0 ? (
          <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5 }}>
            {formatDuration(elapsedMs)}
          </AppText>
        ) : null}
        <View style={{ flex: 1 }} />
        <Ionicons name="chevron-up" size={15} color={colors.textSecondary} />
      </Pressable>
      {running && run.status !== 'queued' ? (
        <Pressable
          testID="code-activity-quick-stop"
          accessibilityRole="button"
          accessibilityLabel={t('code.agent.stop')}
          disabled={stopping}
          onPress={onStop}
          style={({ pressed }) => [styles.stopBtn, (stopping || pressed) && { opacity: 0.7 }]}
        >
          <Ionicons name="stop-circle-outline" size={13} color={colors.danger} />
          <AppText style={{ color: colors.danger, fontFamily: fonts.medium, fontSize: 11 }}>
            {stopping ? t('code.agent.stopping') : t('code.agent.stop')}
          </AppText>
        </Pressable>
      ) : null}
      {running ? (
        <View style={styles.shimmerTrack} pointerEvents="none">
          <Shimmer height={2} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingHorizontal: 7,
    paddingVertical: 5,
    overflow: 'hidden',
    marginBottom: 7,
  },
  wrapWaiting: {
    borderColor: 'rgba(251,191,107,0.35)',
    backgroundColor: colors.warningSoft,
  },
  main: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    minWidth: 0,
    height: 26,
  },
  icon: {
    width: 22,
    height: 22,
    borderRadius: radii.xs,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  status: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 17,
    flexShrink: 1,
  },
  stopBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    height: 26,
    paddingHorizontal: 7,
    borderRadius: radii.pill,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
  },
  shimmerTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
});
