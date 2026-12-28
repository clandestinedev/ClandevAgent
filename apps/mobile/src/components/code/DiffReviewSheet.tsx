import { Ionicons } from '@expo/vector-icons';
import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Badge } from '@/components/ui/Card';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/i18n';
import { diffLines, diffStats } from '@/lib/diff';
import { colors, fonts, radii } from '@/theme';
import type { ChangeAction, CodeChange, CodeChangeSet } from '@/types/api';

export type DiffBusyAction = 'apply' | 'reject' | 'undo' | null;

export function changeActionLabel(action: ChangeAction, t: (key: string) => string): string {
  if (action === 'create') return t('code.diff.newFile');
  if (action === 'delete') return t('code.diff.deletedFile');
  return t('code.diff.modifiedFile');
}

export function ChangeStats({ change, t }: { change: CodeChange; t: (key: string, vars?: Record<string, string | number>) => string }) {
  const stats = useMemo(() => {
    if (change.action === 'delete') return diffStats(diffLines(change.previous_content, null));
    if (change.action === 'create') return diffStats(diffLines(null, change.new_content));
    return diffStats(diffLines(change.previous_content, change.new_content));
  }, [change]);
  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      <AppText style={{ fontFamily: fonts.monoMedium, fontSize: 10.5, color: colors.success }}>
        {t('code.diff.added', { count: stats.added })}
      </AppText>
      <AppText style={{ fontFamily: fonts.monoMedium, fontSize: 10.5, color: colors.danger }}>
        {t('code.diff.removed', { count: stats.removed })}
      </AppText>
    </View>
  );
}

export function statusBadge(
  status: CodeChangeSet['status'],
  t: (key: string) => string,
): { label: string; tone: 'primary' | 'success' | 'danger' | 'neutral'; icon: keyof typeof Ionicons.glyphMap } {
  switch (status) {
    case 'proposed':
      return { label: t('code.workspace.proposedBadge'), tone: 'primary', icon: 'git-compare-outline' };
    case 'applied':
      return { label: t('code.workspace.appliedBadge'), tone: 'success', icon: 'checkmark-circle-outline' };
    case 'rejected':
      return { label: t('code.workspace.rejectedBadge'), tone: 'danger', icon: 'close-circle-outline' };
    case 'undone':
      return { label: t('code.workspace.undoneBadge'), tone: 'neutral', icon: 'arrow-undo-outline' };
  }
}

function DiffBlock({ change }: { change: CodeChange }) {
  const { t } = useI18n();
  const lines = useMemo(() => {
    if (change.action === 'delete') return diffLines(change.previous_content, null);
    if (change.action === 'create') return diffLines(null, change.new_content);
    return diffLines(change.previous_content, change.new_content);
  }, [change]);

  return (
    <View style={styles.changeCard}>
      <View style={styles.changeHeader}>
        <View style={{ flex: 1, gap: 4 }}>
          <AppText variant="mono" color={colors.text} numberOfLines={1} style={{ fontSize: 12 }}>
            {change.path}
          </AppText>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            <Badge
              label={changeActionLabel(change.action, t)}
              tone={change.action === 'delete' ? 'danger' : change.action === 'create' ? 'success' : 'warning'}
              compact
            />
            <ChangeStats change={change} t={t} />
          </View>
        </View>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.diffScroll}>
        <View style={{ minWidth: '100%' }}>
          {lines.length === 0 ? (
            <AppText variant="small" color={colors.textSecondary} style={{ padding: 10 }}>
              {t('code.diff.noDiff')}
            </AppText>
          ) : (
            lines.map((line, index) => {
              const bg =
                line.type === 'add'
                  ? 'rgba(110, 231, 183, 0.10)'
                  : line.type === 'remove'
                    ? 'rgba(248, 113, 113, 0.10)'
                    : 'transparent';
              const mark = line.type === 'add' ? '+' : line.type === 'remove' ? '−' : ' ';
              const markColor =
                line.type === 'add' ? colors.success : line.type === 'remove' ? colors.danger : colors.textSecondary;
              return (
                <View key={index} style={[styles.diffLine, { backgroundColor: bg }]}>
                  <AppText style={[styles.lineNo, { color: colors.textSecondary }]}>
                    {line.oldNo ?? ''}
                  </AppText>
                  <AppText style={[styles.lineNo, { color: colors.textSecondary }]}>
                    {line.newNo ?? ''}
                  </AppText>
                  <AppText style={[styles.lineMark, { color: markColor }]}>{mark}</AppText>
                  <AppText
                    style={{
                      fontFamily: fonts.mono,
                      fontSize: 11.5,
                      lineHeight: 17,
                      color: line.type === 'equal' ? colors.textSecondary : colors.text,
                    }}
                  >
                    {line.text || ' '}
                  </AppText>
                </View>
              );
            })
          )}
        </View>
      </ScrollView>
    </View>
  );
}

export function DiffReviewSheet({
  visible,
  changeset,
  onClose,
  onApply,
  onReject,
  onUndo,
  busyAction,
}: {
  visible: boolean;
  changeset: CodeChangeSet | null;
  onClose: () => void;
  onApply: (cs: CodeChangeSet) => void;
  onReject: (cs: CodeChangeSet) => void;
  onUndo: (cs: CodeChangeSet, changeId?: string) => void;
  busyAction: DiffBusyAction;
}) {
  const { t } = useI18n();
  const cs = changeset;
  const status = cs ? statusBadge(cs.status, t) : null;

  return (
    <BottomSheet
      visible={visible && !!cs}
      onClose={onClose}
      title={t('code.diff.title')}
      subtitle={t('code.diff.subtitle')}
      testID="diff-review-sheet"
      footer={
        cs ? (
          cs.status === 'proposed' ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button
                testID="diff-reject-button"
                label={t('code.diff.reject')}
                variant="secondary"
                icon="close-outline"
                loading={busyAction === 'reject'}
                disabled={!!busyAction}
                onPress={() => onReject(cs)}
                style={{ flex: 1 }}
              />
              <Button
                testID="diff-apply-button"
                label={t('code.diff.apply')}
                icon="checkmark-outline"
                loading={busyAction === 'apply'}
                disabled={!!busyAction}
                onPress={() => onApply(cs)}
                style={{ flex: 1.3 }}
              />
            </View>
          ) : cs.status === 'applied' ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button label={t('common.close')} variant="secondary" onPress={onClose} style={{ flex: 1 }} />
              <Button
                testID="diff-undo-button"
                label={t('code.diff.undo')}
                icon="arrow-undo-outline"
                variant="danger"
                loading={busyAction === 'undo'}
                disabled={!!busyAction}
                onPress={() => onUndo(cs)}
                style={{ flex: 1 }}
              />
            </View>
          ) : (
            <Button label={t('common.close')} variant="secondary" onPress={onClose} fullWidth />
          )
        ) : null
      }
    >
      {cs ? (
        <View style={{ gap: 10, paddingBottom: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {status ? <Badge label={status.label} tone={status.tone} icon={status.icon} /> : null}
            <Badge label={t('code.workspace.changesCount', { count: cs.changes.length })} tone="neutral" />
          </View>
          {cs.prompt ? (
            <View style={styles.promptBox}>
              <AppText variant="small" color={colors.textSecondary} numberOfLines={2}>
                “{cs.prompt}”
              </AppText>
            </View>
          ) : null}
          {cs.explanation ? (
            <AppText variant="small" color={colors.textSecondary}>
              {cs.explanation}
            </AppText>
          ) : null}
          {cs.changes.length === 0 ? (
            <AppText variant="small" color={colors.textSecondary} align="center" style={{ paddingVertical: 16 }}>
              {t('code.workspace.noChanges')}
            </AppText>
          ) : (
            cs.changes.map(change => (
              <View key={change.id} style={{gap:6}}>
                <DiffBlock change={change} />
                {change.status === 'reverted' ? <AppText variant="small">{t('code.workspace.undoneBadge')}</AppText> :
                  cs.status === 'applied' && change.status === 'applied' && cs.changes.length > 1 ?
                    <Button label={t('code.diff.undo') + ' · ' + change.path} size="sm" variant="secondary"
                      disabled={!!busyAction} onPress={() => onUndo(cs,change.id)} /> : null}
              </View>
            ))
          )}
        </View>
      ) : null}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  promptBox: {
    borderLeftWidth: 2,
    borderLeftColor: colors.primaryBorder,
    paddingLeft: 9,
    paddingVertical: 2,
  },
  changeCard: {
    backgroundColor: colors.elevated,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  changeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSoft,
  },
  diffScroll: {
    maxHeight: 220,
    backgroundColor: '#101017',
  },
  diffLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    minHeight: 22,
    paddingVertical: 2,
  },
  lineNo: {
    width: 26,
    textAlign: 'right',
    fontFamily: fonts.mono,
    fontSize: 10,
    lineHeight: 17,
    paddingRight: 5,
    opacity: 0.65,
  },
  lineMark: {
    width: 16,
    textAlign: 'center',
    fontFamily: fonts.monoBold,
    fontSize: 11.5,
    lineHeight: 17,
  },
});
