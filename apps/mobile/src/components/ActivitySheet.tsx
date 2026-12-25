import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { EmptyState } from '@/components/ui/EmptyState';
import { Shimmer } from '@/components/ui/Shimmer';
import { useI18n } from '@/i18n';
import { useActivity, type ActivityTask, type TaskKind } from '@/store/activity';
import { colors, fonts, radii } from '@/theme';

const KIND_ICON: Record<TaskKind, keyof typeof Ionicons.glyphMap> = {
  chat: 'chatbubble-ellipses-outline',
  dropdoc: 'document-text-outline',
  code: 'code-slash-outline',
  upload: 'cloud-upload-outline',
};

function useStageText() {
  const { t } = useI18n();
  return (task: ActivityTask): { label: string; detail: string | null } => {
    const label = t(`activity.stages.${task.stage}`);
    let detail: string | null = null;
    if (task.detail?.current && task.detail?.total) {
      detail = t('activity.detailReading', { current: task.detail.current, total: task.detail.total });
    } else if (task.detail?.label) {
      detail = task.detail.label;
    } else if (task.stage === 'searching') {
      detail = t('activity.detailSearching');
    } else if (task.kind === 'dropdoc' && task.stage === 'processing') {
      detail = t('activity.detailMapping');
    } else if (task.kind === 'chat' && task.stage === 'writing') {
      detail = t('activity.detailWriting');
    }
    return { label, detail };
  };
}

export function ActivitySheet() {
  const { sheetOpen, closeActivity, activeTasks, recentTasks, stopTask } = useActivity();
  const { t } = useI18n();
  const stageText = useStageText();

  return (
    <BottomSheet
      visible={sheetOpen}
      onClose={closeActivity}
      title={t('activity.title')}
      subtitle={t('activity.openSheetHint')}
      testID="activity-sheet"
    >
      {activeTasks.length === 0 ? (
        <EmptyState
          icon="pulse-outline"
          title={t('activity.emptyTitle')}
          body={t('activity.emptyBody')}
          compact
        />
      ) : (
        <View style={{ gap: 7, marginTop: 4 }}>
          {activeTasks.map((task) => {
            const { label, detail } = stageText(task);
            const hasProgress = typeof task.progress === 'number';
            return (
              <View key={task.id} style={styles.taskCard}>
                <View style={styles.taskTop}>
                  <View style={styles.taskIcon}>
                    <Ionicons name={KIND_ICON[task.kind]} size={15} color={colors.primaryGlow} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <AppText variant="smallMedium" numberOfLines={1}>
                      {task.title}
                    </AppText>
                    <AppText style={[styles.stage, { color: colors.primaryGlow }]}>{label}</AppText>
                    {detail ? (
                      <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 1 }}>
                        {detail}
                      </AppText>
                    ) : null}
                  </View>
                  {task.stoppable !== false ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('activity.stop')}
                      onPress={() => stopTask(task.id)}
                      style={({ pressed }) => [styles.stopBtn, pressed && { opacity: 0.7 }]}
                    >
                      <Ionicons name="stop-circle-outline" size={14} color={colors.danger} />
                      <AppText style={styles.stopText}>{t('activity.stop')}</AppText>
                    </Pressable>
                  ) : null}
                </View>
                <View style={{ marginTop: 8 }}>
                  {hasProgress ? (
                    <View style={styles.progressTrack}>
                      <View
                        style={[
                          styles.progressFill,
                          { width: `${Math.max(4, Math.min(100, task.progress as number))}%` },
                        ]}
                      />
                    </View>
                  ) : (
                    <Shimmer height={3} />
                  )}
                </View>
              </View>
            );
          })}
        </View>
      )}

      {recentTasks.length > 0 ? (
        <View style={{ marginTop: 13 }}>
          <AppText variant="eyebrow" color={colors.textSecondary} style={{ marginBottom: 8 }}>
            {t('activity.recentTitle')}
          </AppText>
          <View style={{ gap: 6 }}>
            {recentTasks.map((task) => {
              const done = task.status === 'done';
              const failed = task.status === 'failed';
              const icon = done ? 'checkmark-circle' : failed ? 'alert-circle' : 'remove-circle';
              const tint = done ? colors.success : failed ? colors.danger : colors.textSecondary;
              const statusLabel = done
                ? t('activity.completed')
                : failed
                  ? t('activity.failed')
                  : t('activity.stopped');
              return (
                <View key={task.id} style={styles.recentRow}>
                  <Ionicons name={icon} size={15} color={tint} />
                  <View style={{ flex: 1 }}>
                    <AppText variant="smallMedium" numberOfLines={1}>
                      {task.title}
                    </AppText>
                    <AppText variant="small" color={colors.textSecondary}>
                      {statusLabel}
                    </AppText>
                  </View>
                </View>
              );
            })}
          </View>
        </View>
      ) : null}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  taskCard: {
    backgroundColor: colors.elevated,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 10,
  },
  taskTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  taskIcon: {
    width: 30,
    height: 30,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stage: {
    fontFamily: fonts.medium,
    fontSize: 12,
    lineHeight: 16,
    marginTop: 1,
  },
  stopBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    height: 28,
    borderRadius: radii.pill,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
  },
  stopText: {
    color: colors.danger,
    fontFamily: fonts.medium,
    fontSize: 11.5,
    lineHeight: 15,
  },
  progressTrack: {
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.border,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: colors.primary,
    borderRadius: 2,
  },
  recentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.elevated,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
});
