import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useToast } from '@/store/toast';
import { describeCode } from '@/lib/errors';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { Badge } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Shimmer } from '@/components/ui/Shimmer';
import { statusBadge, type DiffBusyAction } from '@/components/code/DiffReviewSheet';
import { useI18n } from '@/i18n';
import { colors, fonts, radii } from '@/theme';
import type { CodeAgentLogEntry, CodeAgentRun, CodeAgentStep, CodeChangeSet } from '@/types/api';

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export function formatDuration(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function agentStatusLabel(run: CodeAgentRun | null, t: Translate): string {
  if (!run) return t('code.agent.ready');
  switch (run.status) {
    case 'queued':
      return t('code.agent.queued');
    case 'running':
      return t(`activity.stages.${run.activity || 'working'}`);
    case 'waiting_approval':
      return t('code.agent.waitingApproval');
    case 'completed':
      return t('activity.completed');
    case 'failed':
      return t('activity.failed');
    case 'cancelled':
      return t('activity.stopped');
  }
}

export function agentActivityIcon(activity: string | null | undefined): keyof typeof Ionicons.glyphMap {
  switch (activity) {
    case 'planning':
      return 'map-outline';
    case 'reading_files':
      return 'folder-open-outline';
    case 'analyzing_code':
      return 'analytics-outline';
    case 'creating_files':
      return 'add-circle-outline';
    case 'editing_code':
      return 'create-outline';
    case 'testing':
      return 'flask-outline';
    case 'debugging':
      return 'bug-outline';
    case 'building':
      return 'hammer-outline';
    case 'updating_preview':
      return 'eye-outline';
    case 'reading':
      return 'reader-outline';
    case 'processing':
      return 'settings-outline';
    case 'searching':
      return 'search-outline';
    case 'installing_dependencies':
      return 'cloud-download-outline';
    case 'thinking':
      return 'sparkles-outline';
    default:
      return 'construct-outline';
  }
}

export function agentActivityLabel(activity: string | null | undefined, t: Translate): string {
  if (!activity) return t('activity.stages.working');
  return t(`activity.stages.${activity}`);
}

function stepIcon(status: CodeAgentStep['status']): { name: keyof typeof Ionicons.glyphMap; color: string } {
  switch (status) {
    case 'running':
      return { name: 'sync-outline', color: colors.primaryGlow };
    case 'completed':
      return { name: 'checkmark-circle', color: colors.success };
    case 'failed':
      return { name: 'close-circle', color: colors.danger };
    case 'skipped':
      return { name: 'remove-circle-outline', color: colors.textSecondary };
    default:
      return { name: 'ellipse-outline', color: colors.textSecondary };
  }
}

function levelColor(level: CodeAgentLogEntry['level']): string {
  switch (level) {
    case 'success':
      return colors.success;
    case 'warning':
      return colors.warning;
    case 'error':
      return colors.danger;
    default:
      return colors.primaryGlow;
  }
}

function StepRow({ step }: { step: CodeAgentStep }) {
  const { t } = useI18n();
  const icon = stepIcon(step.status);
  const statusText =
    step.status === 'running'
      ? t('code.agent.stepRunning')
      : step.status === 'completed'
        ? t('code.agent.stepCompleted')
        : step.status === 'failed'
          ? t('code.agent.stepFailed')
          : step.status === 'skipped'
            ? t('code.agent.stepSkipped')
            : t('code.agent.stepPending');
  const running = step.status === 'running';
  return (
    <View style={[styles.stepRow, running && styles.stepRowRunning]}>
      <View style={styles.stepIconWrap}>
        {running ? (
          <ActivityIndicator size="small" color={colors.primaryGlow} style={{ transform: [{ scale: 0.8 }] }} />
        ) : (
          <Ionicons name={icon.name} size={19} color={icon.color} />
        )}
      </View>
      <View style={{ flex: 1, gap: 3 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <AppText variant="smallMedium" style={{ flex: 1, fontSize: 13.5 }} numberOfLines={2}>
            {step.title}
          </AppText>
          <AppText
            style={{
              color: running ? colors.primaryGlow : icon.color,
              fontFamily: fonts.medium,
              fontSize: 11,
              lineHeight: 15,
            }}
          >
            {statusText}
          </AppText>
        </View>
        {step.summary && step.summary !== step.title ? (
          <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 12, lineHeight: 17 }}>
            {step.summary}
          </AppText>
        ) : null}
        {step.error && step.status === 'failed' ? (
          <AppText variant="mono" color={colors.danger} numberOfLines={3} style={{ fontSize: 10.5, lineHeight: 15 }}>
            {step.error}
          </AppText>
        ) : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 2 }}>
          {(step.files || []).slice(0, 6).map((file) => (
            <View key={file} style={styles.fileChip}>
              <Ionicons name="document-text-outline" size={10} color={colors.primaryGlow} />
              <AppText variant="mono" color={colors.primaryGlow} numberOfLines={1} style={{ fontSize: 10, maxWidth: 160 }}>
                {file}
              </AppText>
            </View>
          ))}
          {(step.files || []).length > 6 ? (
            <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10, alignSelf: 'center' }}>
              +{(step.files || []).length - 6}
            </AppText>
          ) : null}
          {step.requires_approval ? (
            <Badge label={t('code.agent.approvalRequiredShort')} tone="warning" icon="alert-circle-outline" compact />
          ) : null}
        </View>
        {running ? <Shimmer height={2.5} style={{ marginTop: 6 }} /> : null}
      </View>
    </View>
  );
}

export function CodeActivitySheet({
  visible,
  onClose,
  run,
  changeset,
  elapsedMs,
  onStop,
  onRetry,
  onOpenDiff,
  onApply,
  onReject,
  onUndo,
  busyAction,
  stopping,
  retrying,
}: {
  visible: boolean;
  onClose: () => void;
  run: CodeAgentRun | null;
  changeset: CodeChangeSet | null;
  elapsedMs: number;
  onStop: () => void;
  onRetry: () => void;
  onOpenDiff: () => void;
  onApply: () => void;
  onReject: () => void;
  onUndo: () => void;
  busyAction: DiffBusyAction;
  stopping: boolean;
  retrying: boolean;
}) {
  const { t } = useI18n();
  const [showLogs, setShowLogs] = useState(false);
  const { showToast } = useToast();
  const copyDiagnostics = async () => {
    if (!run) return;
    // Only copy protocol metadata. Legacy logs may contain source or provider text.
    const { id, correlation_id, status, iterations, duration_ms, logs } = run;
    const safeCode = (value?: string | null) => value && /^[a-z0-9_]{1,50}$/.test(value) ? value : undefined;
    const safeModel = (value?: string) => value && /^(?:@cf\/|deepseek\/)[a-z0-9./@_-]{1,100}$/.test(value) ? value : undefined;
    try {
      await Clipboard.setStringAsync(JSON.stringify({ id, correlation_id, status, iterations, duration_ms,
        error: safeCode(run.error),
        events: logs.map(entry => ({ time:entry.ts, stage:safeCode(entry.scope), level:entry.level,
          provider:safeCode(entry.provider), model:safeModel(entry.model), strategy:safeCode(entry.strategy),
          phase:safeCode(entry.stage), parameters:entry.parameters?.map(safeCode).filter(Boolean),
          code:safeCode(entry.code), upstream:safeCode(entry.provider_code), status:entry.http_status, ms:entry.duration_ms,
          output_tokens:entry.output_tokens, reasoning_tokens:entry.reasoning_tokens })),
      }, null, 2));
      showToast(t('common.copied'), 'success');
    } catch { showToast(t('errors.generic'), 'danger'); }
  };

  useEffect(() => {
    if (!visible) setShowLogs(false);
  }, [visible]);

  const statusMeta = changeset ? statusBadge(changeset.status, t) : null;
  const active = run?.status === 'queued' || run?.status === 'running';
  const created = run ? run.files.filter((f) => f.action === 'create').length : 0;
  const modified = run ? run.files.filter((f) => f.action === 'update').length : 0;
  const deleted = run ? run.files.filter((f) => f.action === 'delete').length : 0;

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title={t('code.agent.panelTitle')}
      subtitle={t('code.agent.panelSubtitle')}
      testID="code-activity-sheet"
      footer={<Button label={t('code.agent.collapsePanel')} variant="secondary" icon="chevron-down" onPress={onClose} fullWidth />}
    >
      {!run ? (
        <EmptyState icon="pulse-outline" title={t('code.agent.noRuns')} body={t('code.agent.idleHint')} compact />
      ) : (
        <View style={{ gap: 12, paddingBottom: 4 }}>
          {/* Active status */}
          <View style={[styles.statusCard, active && styles.statusCardActive]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 11 }}>
              <View style={styles.statusIcon}>
                {active ? (
                  <ActivityIndicator size="small" color={colors.primaryGlow} />
                ) : (
                  <Ionicons
                    name={
                      run.status === 'completed'
                        ? 'checkmark-circle'
                        : run.status === 'failed'
                          ? 'alert-circle'
                          : run.status === 'waiting_approval'
                            ? 'time-outline'
                            : 'stop-circle-outline'
                    }
                    size={22}
                    color={
                      run.status === 'completed'
                        ? colors.success
                        : run.status === 'failed'
                          ? colors.danger
                          : colors.primaryGlow
                    }
                  />
                )}
              </View>
              <View style={{ flex: 1 }}>
                <AppText style={{ color: colors.primaryGlow, fontFamily: fonts.semibold, fontSize: 15.5, lineHeight: 21 }}>
                  {agentStatusLabel(run, t)}
                </AppText>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                  <Badge label={run.mode === 'agent' ? t('code.agent.modeAgent') : t('code.agent.modeChat')} tone={run.mode === 'agent' ? 'primary' : 'warning'} compact />
                  <Badge label={`${t('code.agent.duration')} ${formatDuration(elapsedMs)}`} tone="neutral" compact icon="timer-outline" />
                  {run.iterations > 0 ? (
                    <Badge label={`${t('code.agent.iterations')} ${run.iterations}/${run.max_iterations}`} tone="neutral" compact icon="repeat-outline" />
                  ) : null}
                </View>
              </View>
            </View>
            {run.summary ? (
              <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 10, fontSize: 13, lineHeight: 19 }}>
                {run.summary}
              </AppText>
            ) : null}
            {active ? <Shimmer height={3} style={{ marginTop: 11 }} /> : null}
            {run.status === 'failed' && run.error ? (
              <AppText variant="small" color={colors.danger} selectable>
                {describeCode(run.error,t,'code.agent.viewLogs')} ({run.error})
              </AppText>
            ) : null}
            {run.status === 'waiting_approval' ? (
              <View style={styles.infoRow}>
                <Ionicons name="information-circle-outline" size={14} color={colors.primaryGlow} />
                <AppText variant="small" color={colors.textSecondary} style={{ flex: 1, fontSize: 12 }}>
                  {t('code.agent.waitingApprovalHint')}
                </AppText>
              </View>
            ) : null}
          </View>

          {run.mode === 'chat' ? (
            <View style={styles.limitBox}>
              <Ionicons name="information-circle-outline" size={16} color={colors.warning} />
              <View style={{ flex: 1 }}>
                <AppText style={{ color: colors.warning, fontFamily: fonts.semibold, fontSize: 12.5 }}>
                  {t('code.agent.limitationTitle')}
                </AppText>
                <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 3, fontSize: 12 }}>
                  {t('code.agent.limitationBody')}
                </AppText>
              </View>
            </View>
          ) : null}

          {/* File summary */}
          {run.files.length > 0 ? (
            <View style={styles.statsRow}>
              <View style={styles.statBox}>
                <AppText style={styles.statNumber}>{created}</AppText>
                <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 11 }}>
                  {t('code.agent.fileCreated')}
                </AppText>
              </View>
              <View style={styles.statBox}>
                <AppText style={styles.statNumber}>{modified}</AppText>
                <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 11 }}>
                  {t('code.agent.fileModified')}
                </AppText>
              </View>
              <View style={styles.statBox}>
                <AppText style={styles.statNumber}>{deleted}</AppText>
                <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 11 }}>
                  {t('code.agent.fileDeleted')}
                </AppText>
              </View>
            </View>
          ) : null}

          {/* Controls */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {active ? (
              <Button
                testID="code-activity-stop"
                label={stopping ? t('code.agent.stopping') : t('code.agent.stop')}
                icon="stop-circle-outline"
                variant="danger"
                size="sm"
                loading={stopping}
                onPress={onStop}
              />
            ) : null}
            {run.status === 'failed' || run.status === 'cancelled' ? (
              <Button
                testID="code-activity-retry"
                label={retrying ? t('code.agent.retrying') : t('code.agent.retry')}
                icon="refresh-outline"
                size="sm"
                loading={retrying}
                onPress={onRetry}
              />
            ) : null}
            {changeset ? (
              <Button
                testID="code-activity-diff"
                label={t('code.agent.viewDiff')}
                icon="git-compare-outline"
                variant="secondary"
                size="sm"
                onPress={onOpenDiff}
              />
            ) : null}
            <Button
              testID="code-activity-logs"
              label={showLogs ? t('code.agent.hideLogs') : t('code.agent.viewLogs') + ' (' + run.logs.length + ')'}
              icon="document-text-outline"
              variant="secondary"
              size="sm"
              onPress={() => setShowLogs((v) => !v)}
            />
          </View>

          {/* Changeset controls */}
          {changeset && statusMeta ? (
            <View style={styles.changeBox}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                <Badge label={statusMeta.label} tone={statusMeta.tone} icon={statusMeta.icon} />
                <Badge label={t('code.workspace.changesCount', { count: changeset.changes.length })} tone="neutral" />
                {changeset.status === 'proposed' ? (
                  <Badge label={t('code.agent.waitingApproval')} tone="warning" icon="time-outline" />
                ) : null}
              </View>
              {changeset.explanation ? (
                <AppText variant="small" color={colors.textSecondary} numberOfLines={3} style={{ marginTop: 5, fontSize: 12 }}>
                  {changeset.explanation}
                </AppText>
              ) : null}
              {changeset.changes.length > 0 ? (
                <View style={{ gap: 4, marginTop: 6 }}>
                  {changeset.changes.slice(0, 6).map((change) => (
                    <View key={change.id} style={styles.changeFileRow}>
                      <Ionicons name="document-text-outline" size={13} color={colors.primaryGlow} />
                      <AppText variant="mono" color={colors.text} numberOfLines={1} style={{ flex: 1, fontSize: 11 }}>
                        {change.path}
                      </AppText>
                      <Badge
                        label={change.action === 'delete' ? t('code.agent.fileDeleted') : change.action === 'create' ? t('code.agent.fileCreated') : t('code.agent.fileModified')}
                        tone={change.action === 'delete' ? 'danger' : change.action === 'create' ? 'success' : 'warning'}
                        compact
                      />
                    </View>
                  ))}
                </View>
              ) : null}
              {changeset.status === 'proposed' ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                  <Button
                    testID="code-activity-apply"
                    label={t('code.agent.applyChanges')}
                    icon="checkmark-outline"
                    size="sm"
                    loading={busyAction === 'apply'}
                    disabled={!!busyAction}
                    onPress={onApply}
                  />
                  <Button
                    testID="code-activity-reject"
                    label={t('code.agent.rejectChanges')}
                    icon="close-outline"
                    variant="danger"
                    size="sm"
                    loading={busyAction === 'reject'}
                    disabled={!!busyAction}
                    onPress={onReject}
                  />
                </View>
              ) : changeset.status === 'applied' ? (
                <View style={{ flexDirection: 'row', gap: 6, marginTop: 8 }}>
                  <Button
                    testID="code-activity-undo"
                    label={t('code.agent.undoChanges')}
                    icon="arrow-undo-outline"
                    variant="danger"
                    size="sm"
                    loading={busyAction === 'undo'}
                    disabled={!!busyAction}
                    onPress={onUndo}
                  />
                </View>
              ) : null}
            </View>
          ) : null}

          {/* Steps */}
          <View>
            <AppText variant="eyebrow" color={colors.textSecondary} style={{ marginBottom: 5 }}>
              {t('code.agent.stepsTitle').toUpperCase()}
            </AppText>
            {run.steps.length === 0 ? (
              <AppText variant="small" color={colors.textSecondary}>
                {t('code.agent.noSteps')}
              </AppText>
            ) : (
              <View style={{ gap: 5 }}>
                {run.steps.map((step) => (
                  <StepRow key={step.id} step={step} />
                ))}
              </View>
            )}
          </View>

          {/* Logs */}
          {showLogs ? (
            <View testID="code-activity-log-list">
              <AppText variant="mono" selectable style={{ fontSize: 11 }}>ID {run.id}</AppText>
              {run.correlation_id && <AppText variant="mono" selectable style={{ fontSize: 11 }}>Trace {run.correlation_id}</AppText>}
              <Button label={t('code.agent.copyDiagnostics')} onPress={copyDiagnostics} icon="copy-outline" variant="secondary" />
              <AppText variant="eyebrow" color={colors.textSecondary} style={{ marginBottom: 5 }}>
                {t('code.agent.logsTitle').toUpperCase()}
              </AppText>
              {run.logs.length === 0 ? (
                <AppText variant="small" color={colors.textSecondary}>
                  {t('code.agent.noLogs')}
                </AppText>
              ) : (
                <View style={{ gap: 5 }}>
                  {run.logs.map((entry, index) => (
                    <View key={`${entry.ts}-${index}`} style={styles.logRow}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <View style={[styles.logLevel, { borderColor: levelColor(entry.level) }]}>
                          <AppText style={{ color: levelColor(entry.level), fontFamily: fonts.monoBold, fontSize: 8.5 }}>
                            {t(`code.agent.logLevels.${entry.level}`)}
                          </AppText>
                        </View>
                        <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5 }}>
                          {new Date(entry.ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                        </AppText>
                        <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5 }}>
                          {entry.scope}
                        </AppText>
                      </View>
                      <AppText variant="mono" color={colors.text} selectable style={{ fontSize: 11, lineHeight: 16, marginTop: 4 }}>
                        {entry.message}
                      </AppText>
                      {entry.files?.length ? (
                        <AppText variant="mono" color={colors.primaryGlow} style={{ fontSize: 10, marginTop: 3 }}>
                          {entry.files.join(' · ')}
                        </AppText>
                      ) : null}
                    </View>
                  ))}
                </View>
              )}
            </View>
          ) : null}

        </View>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  statusCard: {
    backgroundColor: colors.elevated,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 10,
  },
  statusCardActive: {
    borderColor: colors.primaryBorder,
  },
  statusIcon: {
    width: 32,
    height: 32,
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    marginTop: 8,
    paddingTop: 7,
    borderTopWidth: 1,
    borderTopColor: colors.borderSoft,
  },
  limitBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    padding: 9,
    borderRadius: radii.md,
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: 'rgba(251,191,107,0.3)',
  },
  statsRow: {
    flexDirection: 'row',
    gap: 6,
  },
  statBox: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 7,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  statNumber: {
    color: colors.text,
    fontFamily: fonts.bold,
    fontSize: 16,
    lineHeight: 20,
  },
  changeBox: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 10,
  },
  changeFileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    padding: 8,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  stepRowRunning: {
    borderColor: colors.primaryBorder,
    backgroundColor: colors.primarySofter,
  },
  stepIconWrap: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.elevated,
  },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radii.xs,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  logRow: {
    backgroundColor: '#101017',
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 7,
  },
  logLevel: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
    borderWidth: 1,
  },
});
