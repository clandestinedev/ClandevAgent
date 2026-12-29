import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DocumentQuestions, DocumentReferences } from '@/components/dropdoc/DocumentQuestions';
import { ActivityButton } from '@/components/ui/ActivityButton';
import { AppText } from '@/components/ui/AppText';
import { Badge, Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { ClandevMark } from '@/components/ui/Logo';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { ActivityStatus, Shimmer, Skeleton } from '@/components/ui/Shimmer';
import { isDropDocActive, syncDropDocActivity } from '@/features/dropdoc';
import { useI18n } from '@/i18n';
import { dropDocApi } from '@/lib/api';
import { describeCode, describeError } from '@/lib/errors';
import { downloadOrShare } from '@/lib/files';
import { formatBytes } from '@/lib/format';
import { useActivity } from '@/store/activity';
import { useToast } from '@/store/toast';
import { colors, fonts, radii, shadows } from '@/theme';
import type { DropDocJob, DropDocResult, DropDocSection } from '@/types/api';

type TabKey = 'preview' | 'edit';
type ExportFormat = 'docx' | 'pdf';

function SectionContent({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  return (
    <View style={{ gap: 3 }}>
      {lines.map((line, index) => {
        const trimmed = line.trim();
        if (!trimmed) return <View key={index} style={{ height: 5 }} />;
        if (trimmed.startsWith('- ') || trimmed.startsWith('• ') || trimmed.startsWith('* ')) {
          return (
            <View key={index} style={styles.bulletRow}>
              <View style={styles.bulletDot} />
              <AppText style={{ flex: 1, fontSize: 14, lineHeight: 21 }}>{trimmed.slice(2)}</AppText>
            </View>
          );
        }
        return (
          <AppText key={index} style={{ fontSize: 14, lineHeight: 21 }}>
            {line}
          </AppText>
        );
      })}
    </View>
  );
}

export default function DropDocResultScreen() {
  const params = useLocalSearchParams<{ jobId: string }>();
  const jobId = String(params.jobId || '');
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const { showToast } = useToast();
  const activity = useActivity();
  const activityRef = useRef(activity);
  activityRef.current = activity;
  const { hasTask, finishTask } = activity;

  const [job, setJob] = useState<DropDocJob | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>('preview');
  const [sections, setSections] = useState<DropDocSection[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [pendingExport, setPendingExport] = useState<ExportFormat | null>(null);
  const [stopping, setStopping] = useState(false);
  const readyInitializedRef = useRef(false);

  const syncTask = useCallback((next: DropDocJob) => {
    if (isDropDocActive(next.status) || activityRef.current.hasTask(`dropdoc-${next.id}`)) {
      syncDropDocActivity(activityRef.current, next);
    }
  }, []);

  const applyReadyResult = useCallback((next: DropDocJob) => {
    if (next.result) {
      setSections(next.result.sections.map((s) => ({ ...s, block_ids: [...s.block_ids] })));
      setWarnings([...next.result.warnings]);
    } else {
      setSections([]);
      setWarnings([]);
    }
    setDirty(false);
  }, []);

  const loadJob = useCallback(async () => {
    try {
      const next = await dropDocApi.getJob(jobId);
      setJob(next);
      syncTask(next);
      if (next.status === 'ready' && !readyInitializedRef.current) {
        readyInitializedRef.current = true;
        applyReadyResult(next);
      }
      setLoadError(null);
      return next;
    } catch (err) {
      setLoadError(describeError(err, t));
      return null;
    } finally {
      setLoading(false);
    }
  }, [applyReadyResult, jobId, syncTask, t]);

  useEffect(() => {
    readyInitializedRef.current = false;
    setLoading(true);
    void loadJob();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  const active = !!job && isDropDocActive(job.status);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const next = await dropDocApi.getJob(jobId);
        if (cancelled) return;
        setJob(next);
        syncTask(next);
        if (next.status === 'ready' && !readyInitializedRef.current) {
          readyInitializedRef.current = true;
          applyReadyResult(next);
        }
      } catch {
        // Next tick retries.
      }
    }, 1200);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [active, applyReadyResult, jobId, syncTask]);

  const updateSection = (id: string, patch: Partial<DropDocSection>) => {
    setSections((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
    setDirty(true);
  };

  const saveChanges = async (): Promise<boolean> => {
    if (!job) return false;
    setSaving(true);
    try {
      const payload: DropDocResult = { sections, warnings };
      const updated = await dropDocApi.saveResult(job.id, payload);
      setJob(updated);
      if (updated.result) {
        setSections(updated.result.sections);
        setWarnings(updated.result.warnings);
      }
      setDirty(false);
      showToast(t('documentPreview.changesSaved'), 'success');
      return true;
    } catch (err) {
      showToast(describeError(err, t, 'documentPreview.exportError'), 'danger');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const performExport = async (format: ExportFormat) => {
    if (!job || exporting) return;
    setExporting(format);
    try {
      const file = await dropDocApi.exportJob(job.id, format);
      showToast(t('documentPreview.exported'), 'success');
      await downloadOrShare(file);
    } catch (err) {
      showToast(describeError(err, t, 'documentPreview.exportError'), 'danger');
    } finally {
      setExporting(null);
    }
  };

  const handleExportPress = (format: ExportFormat) => {
    if (dirty) setPendingExport(format);
    else void performExport(format);
  };

  const confirmSaveAndExport = async () => {
    const format = pendingExport;
    setPendingExport(null);
    if (!format) return;
    const ok = await saveChanges();
    if (ok) await performExport(format);
  };

  const handleStop = async () => {
    if (!job || stopping) return;
    setStopping(true);
    try {
      const updated = await dropDocApi.cancelJob(job.id);
      setJob(updated);
      syncTask(updated);
    } catch (err) {
      showToast(describeError(err, t), 'danger');
      void loadJob();
    } finally {
      setStopping(false);
    }
  };

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/drop-doc');
  };

  const header = (
    <PageHeader
      compact
      onBack={goBack}
      eyebrow={t('documentPreview.resultBadge')}
      title={job?.template_name || t('documentPreview.title')}
      right={<ActivityButton compact />}
    />
  );

  if (loading) {
    return (
      <Screen topInset testID="dropdoc-result-screen">
        {header}
        <View style={{ paddingHorizontal: 14, gap: 8, paddingTop: 8 }}>
          <Skeleton width="60%" height={11} />
          <Skeleton width="100%" height={38} radius={12} />
          <Skeleton width="100%" height={170} radius={14} />
          <Skeleton width="92%" height={12} />
          <Skeleton width="76%" height={12} />
        </View>
      </Screen>
    );
  }

  if (loadError || !job) {
    return (
      <Screen topInset testID="dropdoc-result-screen">
        {header}
        <EmptyState
          icon="cloud-offline-outline"
          title={t('documentPreview.notFound')}
          body={loadError || undefined}
          action={<Button label={t('documentPreview.backToDropDoc')} variant="secondary" onPress={goBack} fullWidth />}
        />
      </Screen>
    );
  }

  if (job.status === 'failed' || job.status === 'cancelled') {
    const failed = job.status === 'failed';
    return (
      <Screen topInset testID="dropdoc-result-screen">
        {header}
        <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 10 }}>
          <Card style={{ alignItems: 'center', paddingVertical: 16 }}>
            <View
              style={[
                styles.stateIcon,
                { backgroundColor: failed ? colors.dangerSoft : colors.elevated, borderColor: failed ? 'rgba(248,113,113,0.3)' : colors.border },
              ]}
            >
              <Ionicons
                name={failed ? 'alert-circle-outline' : 'stop-circle-outline'}
                size={22}
                color={failed ? colors.danger : colors.textSecondary}
              />
            </View>
            <AppText variant="h2" align="center" style={{ marginTop: 10 }}>
              {failed ? t('documentPreview.failedTitle') : t('documentPreview.cancelledTitle')}
            </AppText>
            <AppText variant="small" color={colors.textSecondary} align="center" style={{ marginTop: 5, maxWidth: 300 }}>
              {failed ? describeCode(job.error, t, 'dropDoc.failedHint') : t('dropDoc.cancelledHint')}
            </AppText>
            <View style={styles.metaChips}>
              <Badge label={job.source_file.original_name} tone="neutral" icon="document-text-outline" />
              <Badge label={job.template_name} tone="primary" icon="document-attach-outline" />
            </View>
            <Button
              label={t('dropDoc.retryCta')}
              icon="add"
              onPress={() => router.replace('/drop-doc')}
              fullWidth
              style={{ marginTop: 12 }}
            />
          </Card>
        </ScrollView>
      </Screen>
    );
  }

  if (active || job.status === 'queued') {
    const stageLabel =
      job.status === 'queued'
        ? t('activity.stages.processing')
        : job.status === 'reading'
          ? t('activity.stages.reading')
          : t('activity.stages.processing');
    const detail =
      job.status === 'queued'
        ? t('dropDoc.queuedHint')
        : job.status === 'reading'
          ? t('dropDoc.stepReading')
          : job.stage === 'finalizing'
            ? t('dropDoc.stepFinalizing')
            : t('dropDoc.stepMapping');
    return (
      <Screen topInset testID="dropdoc-result-screen">
        {header}
        <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 22 }}>
          <Card style={{ padding: 14 }}>
            <View style={{ alignItems: 'center' }}>
              <View style={[styles.processingTile, shadows.glow]}>
                <ClandevMark size={30} color={colors.text} strokeWidth={1.2} />
              </View>
              <AppText variant="h2" align="center" style={{ marginTop: 10 }}>
                {t('documentPreview.processingTitle')}
              </AppText>
              <AppText variant="small" color={colors.textSecondary} align="center" style={{ marginTop: 4, fontSize: 12 }}>
                {t('documentPreview.processingBody')}
              </AppText>
            </View>

            <View style={styles.activityCard}>
              <ActivityStatus label={stageLabel} detail={detail} />
              <View style={{ marginTop: 9, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Shimmer height={4} style={{ flex: 1 }} />
              </View>
            </View>

            <View style={{ gap: 6, marginTop: 11 }}>
              <View style={styles.processingRow}>
                <Ionicons name="document-text-outline" size={14} color={colors.primaryGlow} />
                <AppText variant="small" color={colors.textSecondary} style={{ flex: 1 }} numberOfLines={1}>
                  {job.source_file.original_name} · {formatBytes(job.source_file.size_bytes)}
                </AppText>
              </View>
              <View style={styles.processingRow}>
                <Ionicons name="document-attach-outline" size={14} color={colors.primaryGlow} />
                <AppText variant="small" color={colors.textSecondary} style={{ flex: 1 }} numberOfLines={1}>
                  {job.template_name}
                </AppText>
              </View>
            </View>

            <Button
              label={t('activity.stop')}
              icon="stop-circle-outline"
              variant="danger"
              loading={stopping}
              onPress={() => void handleStop()}
              fullWidth
              style={{ marginTop: 12 }}
            />
          </Card>
        </ScrollView>
      </Screen>
    );
  }

  // Ready state
  const total = sections.length;
  const done = sections.filter((s) => !s.needs_input && s.content.trim().length > 0).length;
  const hasPendingExport = !!pendingExport;

  return (
    <Screen topInset testID="dropdoc-result-screen">
      {header}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={0}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.metaRow}>
          <Badge label={t('dropDoc.statusReady')} tone="success" icon="checkmark-circle-outline" />
          <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10.5 }}>
            {t('documentPreview.sectionsCount', { count: total }).toUpperCase()}
          </AppText>
          <View style={{ flex: 1 }} />
          <AppText variant="mono" color={colors.primaryGlow} style={{ fontSize: 10.5 }}>
            {t('documentPreview.completeCount', { done, total })}
          </AppText>
        </View>

        <Card style={styles.originCard}>
          <View style={{ flex: 1, gap: 5 }}>
            <AppText variant="eyebrow" color={colors.textSecondary}>
              {t('documentPreview.sourceLabel').toUpperCase()}
            </AppText>
            <AppText variant="small" numberOfLines={1}>
              {job.source_file.original_name}
            </AppText>
          </View>
          <Ionicons name="arrow-forward" size={16} color={colors.textSecondary} />
          <View style={{ flex: 1, gap: 5 }}>
            <AppText variant="eyebrow" color={colors.textSecondary}>
              {t('documentPreview.templateLabel').toUpperCase()}
            </AppText>
            <AppText variant="small" numberOfLines={1}>
              {job.template_name}
            </AppText>
          </View>
        </Card>

        <SegmentedControl<TabKey>
          options={[
            { label: t('documentPreview.previewTab'), value: 'preview', icon: 'eye-outline' },
            { label: t('documentPreview.editTab'), value: 'edit', icon: 'create-outline' },
          ]}
          value={tab}
          onChange={setTab}
          style={{ marginTop: 8 }}
        />

        {tab === 'preview' ? (
          <>
            <View style={[styles.paper, shadows.card]} testID="document-preview-paper">
              <AppText variant="eyebrow" color={colors.primaryGlow}>
                {t('documentPreview.resultBadge')}
              </AppText>
              <AppText variant="h2" style={{ marginTop: 4, marginBottom: 2 }}>
                {job.template_name}
              </AppText>
              <View style={styles.paperDivider} />
              {sections.length === 0 ? (
                <EmptyState icon="document-outline" title={t('documentPreview.resultEmpty')} compact />
              ) : (
                sections.map((section) => {
                  const showText = section.content.trim().length > 0;
                  if (!showText && !section.needs_input) return null;
                  return (
                    <View key={section.id} style={{ marginTop: 10 }}>
                      <AppText variant="eyebrow" color={colors.textSecondary} style={{ marginBottom: 4 }}>
                        {section.label.toUpperCase()}
                      </AppText>
                      {section.needs_input ? (
                        <View style={styles.needsBox}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Ionicons name="alert-circle-outline" size={15} color={colors.warning} />
                            <AppText style={{ color: colors.warning, fontFamily: fonts.semibold, fontSize: 12.5 }}>
                              {t('documentPreview.needsInput')}
                            </AppText>
                          </View>
                          {showText ? <SectionContent content={section.content} /> : null}
                          <AppText variant="small" color={colors.warning} style={{ marginTop: showText ? 4 : 0, fontSize: 12 }}>
                            {section.note || t('documentPreview.needsInputHint')}
                          </AppText>
                        </View>
                      ) : (
                        <SectionContent content={section.content} />
                      )}
                      {section.source_excerpt && !section.needs_input ? (
                        <View style={styles.excerpt}>
                          <AppText variant="eyebrow" color={colors.textSecondary} style={{ marginBottom: 3, fontSize: 9 }}>
                            {t('documentPreview.sourceExcerpt').toUpperCase()}
                          </AppText>
                          <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 12 }}>
                            “{section.source_excerpt}”
                          </AppText>
                        </View>
                      ) : null}
                    </View>
                  );
                })
              )}
            </View>

            {job.coverage && (job.coverage.selected < job.coverage.total || job.references?.length) ? (
              <Card style={{ gap: 8, marginTop: 8 }}>
                {job.coverage.selected < job.coverage.total ? (
                  <AppText variant="small" color={colors.textSecondary}>{t('dropDoc.partialContext', job.coverage)}</AppText>
                ) : null}
                <DocumentReferences references={job.references || []} />
              </Card>
            ) : null}
            {job.coverage || Array.isArray(job.questions) ? (
              <DocumentQuestions key={job.id} job={job}
                onAnswer={answer => setJob(current => current ? {
                  ...current, questions: [...(current.questions || []), answer],
                } : current)} />
            ) : null}
            {warnings.length > 0 ? (
              <Card style={{ marginTop: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 5 }}>
                  <Ionicons name="information-circle-outline" size={16} color={colors.primaryGlow} />
                  <AppText variant="eyebrow" color={colors.textSecondary}>
                    {t('documentPreview.warningsTitle').toUpperCase()}
                  </AppText>
                </View>
                {warnings.map((warning, i) => (
                  <View key={i} style={styles.warningRow}>
                    <View style={styles.bulletDot} />
                    <AppText variant="small" color={colors.textSecondary} style={{ flex: 1 }}>
                      {warning}
                    </AppText>
                  </View>
                ))}
              </Card>
            ) : null}
          </>
        ) : (
          <View style={{ marginTop: 8, gap: 8 }}>
            <AppText variant="small" color={colors.textSecondary} style={{ paddingHorizontal: 2 }}>
              {t('documentPreview.editSectionHint')}
            </AppText>
            {sections.length === 0 ? (
              <EmptyState icon="document-outline" title={t('documentPreview.resultEmpty')} compact />
            ) : (
              sections.map((section, index) => (
                <Card key={section.id} style={{ gap: 7 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10.5 }}>
                      {String(index + 1).padStart(2, '0')}
                    </AppText>
                    <AppText variant="smallMedium" style={{ flex: 1 }}>
                      {section.label}
                    </AppText>
                    {section.needs_input ? (
                      <Badge label={t('documentPreview.needsInput')} tone="warning" icon="alert-circle-outline" compact />
                    ) : (
                      <Badge label={t('documentPreview.complete')} tone="success" icon="checkmark-circle-outline" compact />
                    )}
                  </View>
                  <Input
                    value={section.content}
                    onChangeText={(text) => updateSection(section.id, { content: text })}
                    placeholder={t('documentPreview.contentPlaceholder')}
                    multiline
                    inputStyle={{ minHeight: 70, fontSize: 13.5, lineHeight: 20 }}
                    containerStyle={{ marginTop: 0 }}
                  />
                  {section.note ? (
                    <View style={styles.noteBox}>
                      <Ionicons name="sparkles-outline" size={14} color={colors.primaryGlow} />
                      <View style={{ flex: 1 }}>
                        <AppText variant="eyebrow" color={colors.textSecondary} style={{ fontSize: 9, marginBottom: 2 }}>
                          {t('documentPreview.noteLabel').toUpperCase()}
                        </AppText>
                        <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 12.5 }}>
                          {section.note}
                        </AppText>
                      </View>
                    </View>
                  ) : null}
                  {section.source_excerpt ? (
                    <View style={styles.excerpt}>
                      <AppText variant="eyebrow" color={colors.textSecondary} style={{ marginBottom: 3, fontSize: 9 }}>
                        {t('documentPreview.sourceExcerpt').toUpperCase()}
                      </AppText>
                      <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 12 }}>
                        “{section.source_excerpt}”
                      </AppText>
                    </View>
                  ) : null}
                  {section.needs_input ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => updateSection(section.id, { needs_input: false })}
                      style={({ pressed }) => [styles.completeBtn, pressed && { opacity: 0.75 }]}
                    >
                      <Ionicons name="checkmark-circle-outline" size={16} color={colors.success} />
                      <AppText style={{ color: colors.success, fontFamily: fonts.medium, fontSize: 12.5 }}>
                        {t('documentPreview.markComplete')}
                      </AppText>
                    </Pressable>
                  ) : (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => updateSection(section.id, { needs_input: true })}
                      style={({ pressed }) => [styles.reopenBtn, pressed && { opacity: 0.75 }]}
                    >
                      <Ionicons name="alert-circle-outline" size={14} color={colors.textSecondary} />
                      <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 12 }}>
                        {t('documentPreview.needsInput')}
                      </AppText>
                    </Pressable>
                  )}
                </Card>
              ))
            )}
          </View>
        )}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 8) }]}>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <Button
            testID="export-docx-button"
            label={t('documentPreview.exportDocx')}
            icon="download-outline"
            variant="secondary"
            size="sm"
            loading={exporting === 'docx'}
            disabled={!!exporting || saving}
            onPress={() => handleExportPress('docx')}
            style={{ flex: 1 }}
          />
          <Button
            testID="export-pdf-button"
            label={t('documentPreview.exportPdf')}
            icon="download-outline"
            variant="secondary"
            size="sm"
            loading={exporting === 'pdf'}
            disabled={!!exporting || saving}
            onPress={() => handleExportPress('pdf')}
            style={{ flex: 1 }}
          />
        </View>
        {dirty || tab === 'edit' ? (
          <Button
            testID="save-result-button"
            label={saving ? t('documentPreview.savingChanges') : t('documentPreview.saveChanges')}
            icon="save-outline"
            size="md"
            loading={saving}
            disabled={!dirty || saving || !!exporting}
            onPress={() => void saveChanges()}
            fullWidth
          />
        ) : null}
      </View>

      </KeyboardAvoidingView>

      <ConfirmDialog
        visible={hasPendingExport}
        tone="primary"
        icon="save-outline"
        title={t('documentPreview.unsavedTitle')}
        body={t('documentPreview.unsavedBody')}
        confirmLabel={t('documentPreview.saveAndExport')}
        cancelLabel={t('common.cancel')}
        loading={saving}
        onCancel={() => setPendingExport(null)}
        onConfirm={() => void confirmSaveAndExport()}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: {
    paddingHorizontal: 14,
    paddingTop: 2,
    paddingBottom: 18,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 7,
  },
  originCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 9,
  },
  paper: {
    marginTop: 8,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 13,
  },
  paperDivider: {
    height: 1,
    backgroundColor: colors.borderSoft,
    marginTop: 9,
    marginBottom: 2,
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  bulletDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.primaryGlow,
    marginTop: 8,
  },
  needsBox: {
    backgroundColor: colors.warningSoft,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: 'rgba(251,191,107,0.32)',
    padding: 9,
    gap: 3,
  },
  excerpt: {
    marginTop: 6,
    paddingLeft: 8,
    borderLeftWidth: 2,
    borderLeftColor: colors.border,
  },
  warningRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    marginTop: 3,
  },
  noteBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    backgroundColor: colors.primarySofter,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    padding: 8,
  },
  completeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    height: 32,
    borderRadius: radii.sm,
    backgroundColor: colors.successSoft,
    borderWidth: 1,
    borderColor: 'rgba(110,231,183,0.3)',
  },
  reopenBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    alignSelf: 'flex-start',
    paddingVertical: 2,
  },
  footer: {
    paddingHorizontal: 12,
    paddingTop: 8,
    gap: 6,
    borderTopWidth: 1,
    borderTopColor: colors.borderSoft,
    backgroundColor: colors.bg,
  },
  stateIcon: {
    width: 48,
    height: 48,
    borderRadius: radii.lg,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  metaChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 5,
    marginTop: 10,
  },
  processingTile: {
    width: 58,
    height: 58,
    borderRadius: 18,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  activityCard: {
    marginTop: 12,
    backgroundColor: colors.elevated,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 10,
  },
  progressTrack: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: colors.primary,
    borderRadius: 2,
  },
  processingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 2,
  },
});
