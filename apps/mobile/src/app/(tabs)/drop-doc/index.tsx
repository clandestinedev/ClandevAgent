import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ModelPickerSheet } from '@/components/sheets/ModelPickerSheet';
import { TemplatePickerSheet } from '@/components/sheets/TemplatePickerSheet';
import { ActivityButton } from '@/components/ui/ActivityButton';
import { AppText } from '@/components/ui/AppText';
import { Badge, Card } from '@/components/ui/Card';
import { Button, IconButton } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { Shimmer, Skeleton } from '@/components/ui/Shimmer';
import { CapabilityChips, ProviderGlyph } from '@/components/ui/ProviderBadge';
import { useDropDocUpload } from '@/hooks/useDropDocUpload';
import { useModelConfigs } from '@/hooks/useModelConfigs';
import { useI18n } from '@/i18n';
import {
  dropDocApi,
  templateApi,
} from '@/lib/api';
import { describeError } from '@/lib/errors';
import { formatBytes, formatRelative } from '@/lib/format';
import {
  dropDocTaskId,
  isDropDocActive,
  syncDropDocActivity,
} from '@/features/dropdoc';
import { useActivity } from '@/store/activity';
import { useToast } from '@/store/toast';
import { colors, fonts, radii } from '@/theme';
import type { DocumentTemplate, DropDocJob } from '@/types/api';

const STATUS_META: Record<
  DropDocJob['status'],
  { labelKey: string; tone: 'neutral' | 'primary' | 'success' | 'danger' | 'warning'; icon: keyof typeof Ionicons.glyphMap }
> = {
  queued: { labelKey: 'dropDoc.statusQueued', tone: 'neutral', icon: 'time-outline' },
  reading: { labelKey: 'dropDoc.statusReading', tone: 'primary', icon: 'reader-outline' },
  mapping: { labelKey: 'dropDoc.statusMapping', tone: 'primary', icon: 'git-network-outline' },
  ready: { labelKey: 'dropDoc.statusReady', tone: 'success', icon: 'checkmark-circle-outline' },
  failed: { labelKey: 'dropDoc.statusFailed', tone: 'danger', icon: 'alert-circle-outline' },
  cancelled: { labelKey: 'dropDoc.statusCancelled', tone: 'neutral', icon: 'stop-circle-outline' },
};

export default function DropDocScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const { showToast } = useToast();
  const models = useModelConfigs();
  const { load: loadModels, configs, loading: modelsLoading, error: modelsError, selectedConfig, selectedId, select: selectModel } = models;
  const activity = useActivity();
  const activityRef = useRef(activity);
  activityRef.current = activity;
  const upload = useDropDocUpload();
  const { source, transfer } = upload;
  const [templates, setTemplates] = useState<DocumentTemplate[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(true);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [templateSheetOpen, setTemplateSheetOpen] = useState(false);
  const [jobs, setJobs] = useState<DropDocJob[]>([]);
  const [jobsLoading, setJobsLoading] = useState(true);
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const [formError, setFormError] = useState<string | null>(null);

  const selectedTemplate = templates.find((tpl) => tpl.id === selectedTemplateId) || null;

  const syncJobs = useCallback((list: DropDocJob[]) => {
    for (const job of list) {
      if (isDropDocActive(job.status) || activityRef.current.hasTask(dropDocTaskId(job.id))) {
        syncDropDocActivity(activityRef.current, job);
      }
    }
  }, []);

  const loadTemplates = useCallback(async () => {
    setTemplatesLoading(true);
    setTemplatesError(null);
    try {
      const list = await templateApi.list();
      setTemplates(list);
      setSelectedTemplateId((prev) =>
        prev && list.some((x) => x.id === prev) ? prev : list.find((x) => x.is_default)?.id || list[0]?.id || null,
      );
    } catch (err) {
      setTemplatesError(describeError(err, t, 'customDoc.loadError'));
    } finally {
      setTemplatesLoading(false);
    }
  }, [t]);

  const loadJobs = useCallback(async () => {
    setJobsLoading(true);
    setJobsError(null);
    try {
      const list = await dropDocApi.listJobs();
      setJobs(list);
      syncJobs(list);
    } catch (err) {
      setJobsError(describeError(err, t));
    } finally {
      setJobsLoading(false);
    }
  }, [syncJobs, t]);

  useFocusEffect(
    useCallback(() => {
      void loadTemplates();
      void loadJobs();
      void loadModels();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  const hasActiveJobs = jobs.some((job) => isDropDocActive(job.status));
  useEffect(() => {
    if (!hasActiveJobs) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const list = await dropDocApi.listJobs();
        if (cancelled) return;
        setJobs(list);
        syncJobs(list);
      } catch {
        // Keep the previous list; the next tick retries.
      }
    };
    const timer = setInterval(() => void tick(), 1200);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [hasActiveJobs, syncJobs]);

  const handlePickSource = () => {
    if (startingRef.current) return;
    setFormError(null);
    void upload.pick();
  };

  const handleStart = async () => {
    if (startingRef.current || upload.busy) return;
    if (!source) {
      setFormError(t('dropDoc.errorNoSource'));
      return;
    }
    if (!selectedTemplate && !source.document) {
      setFormError(t('dropDoc.errorNoTemplate'));
      return;
    }
    if (!selectedConfig) {
      setFormError(t('dropDoc.errorNoModel'));
      setPickerOpen(true);
      return;
    }
    setFormError(null);
    startingRef.current = true;
    setStarting(true);
    try {
      const job = await dropDocApi.createJob({
        source_file_id: source.id,
        template_id: selectedTemplate?.id,
        model_config_id: selectedConfig.id,
      });
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
      syncDropDocActivity(activityRef.current, job);
      upload.clearSource();
      upload.dismiss();
      router.push(`/drop-doc/${job.id}`);
    } catch (err) {
      setFormError(describeError(err, t, 'dropDoc.errorStart'));
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };

  const handleCancelJob = async (job: DropDocJob) => {
    try {
      const updated = await dropDocApi.cancelJob(job.id);
      setJobs((prev) => prev.map((j) => (j.id === job.id ? updated : j)));
      syncDropDocActivity(activityRef.current, updated);
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    }
  };

  const steps = [
    { n: '1', label: t('dropDoc.stepSource'), done: !!source },
    { n: '2', label: t('dropDoc.stepTemplate'), done: !!selectedTemplate || !!source?.document },
    { n: '3', label: t('dropDoc.stepResult'), done: false },
  ];

  return (
    <Screen topInset testID="dropdoc-screen">
      <PageHeader
        compact
        eyebrow={t('dropDoc.eyebrow')}
        title={t('dropDoc.title')}
        right={<ActivityButton compact />}
      />

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.stepper}>
          {steps.map((step, index) => (
            <React.Fragment key={step.n}>
              <View style={styles.stepItem}>
                <View style={[styles.stepCircle, step.done && styles.stepCircleDone]}>
                  {step.done ? (
                    <Ionicons name="checkmark" size={14} color={colors.primaryGlow} />
                  ) : (
                    <AppText style={[styles.stepNumber, index === 0 && { color: colors.primaryGlow }]}>{step.n}</AppText>
                  )}
                </View>
                <AppText variant="small" color={step.done ? colors.text : colors.textSecondary} style={{ fontSize: 12 }}>
                  {step.label}
                </AppText>
              </View>
              {index < steps.length - 1 ? <View style={styles.stepLine} /> : null}
            </React.Fragment>
          ))}
        </View>

        {/* 1. Source */}
        <View style={styles.section}>
          <AppText variant="eyebrow" color={colors.textSecondary} style={styles.sectionLabel}>
            {`01 · ${t('dropDoc.sourceLabel').toUpperCase()}`}
          </AppText>
          {transfer ? (
            <Card style={{ gap: 8, padding: 12 }} testID="dropdoc-source-transfer">
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {upload.busy ? <ActivityIndicator size="small" color={colors.primaryGlow} /> : null}
                <AppText variant="smallMedium" color={transfer.error ? colors.danger : colors.text}>
                  {t('dropDoc.transfer.' + transfer.phase)}
                </AppText>
              </View>
              {transfer.file ? (
                <AppText variant="small" color={colors.textSecondary}>
                  {transfer.file.name}{transfer.file.size === undefined ? '' : ' · ' + formatBytes(transfer.file.size)}
                </AppText>
              ) : null}
              {transfer.phase === 'uploading' && transfer.ratio !== undefined ? (
                <View style={styles.jobProgressRow} accessibilityRole="progressbar"
                  accessibilityValue={{ min: 0, max: 100, now: Math.floor(transfer.ratio * 100) }}>
                  <View style={styles.progressTrack}>
                    <View style={[styles.progressFill, { width: (transfer.ratio * 100) + '%' }]} />
                  </View>
                  <AppText variant="mono" color={colors.textSecondary}>{Math.floor(transfer.ratio * 100)}%</AppText>
                </View>
              ) : null}
              {transfer.error ? (
                <AppText variant="small" color={colors.danger} accessibilityLiveRegion="polite">
                  {describeError(transfer.error, t, 'attachments.uploadFailed')}
                </AppText>
              ) : null}
              {transfer.error?.requestId ? (
                <AppText variant="mono" color={colors.textSecondary} selectable>
                  {t('dropDoc.requestId', { id: transfer.error.requestId })}
                </AppText>
              ) : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {transfer.phase === 'uploading' || transfer.phase === 'extracting' ? (
                  <Button label={t('common.cancel')} size="sm" variant="secondary" onPress={upload.cancel} />
                ) : null}
                {transfer.canRetry ? (
                  <Button label={t('common.retry')} size="sm" variant="secondary" onPress={upload.retry} />
                ) : null}
                {!upload.busy ? (
                  <>
                    <Button label={t('dropDoc.chooseSource')} size="sm" variant="secondary" onPress={handlePickSource} />
                    <Button label={t('common.close')} size="sm" variant="ghost" onPress={upload.dismiss} />
                  </>
                ) : null}
              </View>
            </Card>
          ) : source ? (
            <Card style={styles.fileCard}>
              <View style={styles.fileIcon}>
                <Ionicons name="document-text-outline" size={22} color={colors.primaryGlow} />
              </View>
              <View style={{ flex: 1 }}>
                <AppText variant="bodyMedium" numberOfLines={1} style={{ fontSize: 14 }}>
                  {source.original_name}
                </AppText>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 4 }}>
                  <Badge label={(source.document?.format || source.original_name.split('.').pop() || 'FILE').toUpperCase()} compact />
                  <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10.5 }}>
                    {formatBytes(source.size_bytes)}
                  </AppText>
                </View>
                <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 5 }}>
                  {t(source.document ? 'dropDoc.readyToAnalyze' : 'dropDoc.sourceBadge')}
                </AppText>
                {source.document?.page_count ? (
                  <AppText variant="small" color={colors.textSecondary}>
                    {t('dropDoc.extractedPages', { count: source.document.page_count - (source.document.empty_pages ?? 0),
                      total: source.document.page_count })}
                  </AppText>
                ) : null}
                {source.document?.sheet_count ? (
                  <AppText variant="small" color={colors.textSecondary}>
                    {t('dropDoc.extractedSheets', { count: source.document.sheet_count })}
                  </AppText>
                ) : null}
                {source.document?.slide_count ? (
                  <AppText variant="small" color={colors.textSecondary}>
                    {t('dropDoc.extractedSlides', { count: source.document.slide_count })}
                  </AppText>
                ) : null}
                {source.document?.has_images ? (
                  <AppText variant="small" color={colors.textSecondary}>{t('dropDoc.imageContent')}</AppText>
                ) : null}
              </View>
              <Button label={t('dropDoc.sourceChange')} variant="ghost" size="sm" onPress={() => void handlePickSource()} />
              <IconButton
                icon="close"
                size={32}
                variant="ghost"
                accessibilityLabel={t('common.remove')}
                onPress={() => void upload.removeSource().catch(error => showToast(describeError(error, t), 'danger'))}
              />
            </Card>
          ) : (
            <Pressable
              testID="dropdoc-source-picker"
              accessibilityRole="button"
              accessibilityLabel={t('dropDoc.chooseSource')}
              onPress={() => void handlePickSource()}
              style={({ pressed }) => [styles.dropzone, pressed && { opacity: 0.8 }]}
            >
              <View style={styles.dropzoneIcon}>
                <Ionicons name="cloud-upload-outline" size={18} color={colors.primaryGlow} />
              </View>
              <View style={{ flex: 1 }}>
                <AppText variant="smallMedium" style={{ fontSize: 13.5 }}>
                  {t('dropDoc.chooseSource')}
                </AppText>
                <AppText variant="small" color={colors.textSecondary} numberOfLines={2} style={{ fontSize: 11.5, marginTop: 1 }}>
                  {t('dropDoc.sourceEmpty')}
                </AppText>
                <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5, marginTop: 4 }}>
                  PDF · DOCX · TXT · CSV · XLSX · PPTX · MD · JSON · XML · HTML
                </AppText>
              </View>
              <Ionicons name="add-circle-outline" size={19} color={colors.primaryGlow} />
            </Pressable>
          )}
        </View>

        {/* 2. Template */}
        <View style={styles.section}>
          <AppText variant="eyebrow" color={colors.textSecondary} style={styles.sectionLabel}>
            {`02 · ${t('dropDoc.templateLabel').toUpperCase()}`}
          </AppText>
          {templatesLoading ? (
            <Card style={styles.skeletonCard}>
              <Skeleton width={40} height={40} radius={12} />
              <View style={{ flex: 1, gap: 8 }}>
                <Skeleton width="58%" height={13} />
                <Skeleton width="38%" height={10} />
              </View>
            </Card>
          ) : templatesError ? (
            <Card style={styles.inlineError}>
              <Ionicons name="cloud-offline-outline" size={17} color={colors.danger} />
              <AppText variant="small" color={colors.danger} style={{ flex: 1 }}>
                {templatesError}
              </AppText>
              <Button label={t('common.retry')} size="sm" variant="secondary" onPress={() => void loadTemplates()} />
            </Card>
          ) : templates.length === 0 ? (
            <Card style={styles.emptyCard}>
              <View style={styles.dropzoneIcon}>
                <Ionicons name="documents-outline" size={17} color={colors.primaryGlow} />
              </View>
              <AppText variant="smallMedium" align="center" style={{ marginTop: 7 }}>
                {t('dropDoc.noTemplatesTitle')}
              </AppText>
              <AppText variant="small" color={colors.textSecondary} align="center" style={{ marginTop: 2, fontSize: 11.5 }}>
                {t(source?.document ? 'dropDoc.defaultAnalysis' : 'dropDoc.noTemplatesBody')}
              </AppText>
              <Button
                label={t('dropDoc.goToCustomDoc')}
                icon="albums-outline"
                variant="soft"
                size="sm"
                onPress={() => router.push('/settings/custom-doc')}
                style={{ marginTop: 8 }}
                fullWidth
              />
            </Card>
          ) : selectedTemplate ? (
            <>
              <Pressable
                testID="dropdoc-template-selected"
                accessibilityRole="button"
                accessibilityLabel={t('dropDoc.templateLabel')}
                onPress={() => setTemplateSheetOpen(true)}
                style={({ pressed }) => [styles.templateCard, pressed && { opacity: 0.85 }]}
              >
                <View style={styles.fileIcon}>
                  <Ionicons name="document-attach-outline" size={22} color={colors.primaryGlow} />
                </View>
                <View style={{ flex: 1 }}>
                  <AppText variant="bodyMedium" numberOfLines={1} style={{ fontSize: 14 }}>
                    {selectedTemplate.name}
                  </AppText>
                  <AppText variant="small" color={colors.textSecondary} numberOfLines={1} style={{ marginTop: 2, fontSize: 12 }}>
                    {selectedTemplate.category} · {t('customDoc.blocksCount', { count: selectedTemplate.structure.blocks.length })}
                  </AppText>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 7 }}>
                    {selectedTemplate.is_default ? <Badge label={t('dropDoc.defaultBadge')} compact /> : null}
                    {selectedTemplate.is_favorite ? (
                      <Badge label={t('dropDoc.favoriteBadge')} tone="warning" icon="star" compact />
                    ) : null}
                  </View>
                </View>
                <View style={styles.swapIcon}>
                  <Ionicons name="swap-horizontal" size={16} color={colors.primaryGlow} />
                </View>
              </Pressable>
              <View style={styles.templateActions}>
                <Button
                  label={t('common.change')}
                  variant="secondary"
                  size="sm"
                  icon="swap-horizontal"
                  onPress={() => setTemplateSheetOpen(true)}
                />
                <Button
                  label={t('dropDoc.manageTemplates')}
                  variant="ghost"
                  size="sm"
                  icon="albums-outline"
                  onPress={() => router.push('/settings/custom-doc')}
                />
              </View>
            </>
          ) : (
            <Pressable
              testID="dropdoc-template-picker"
              accessibilityRole="button"
              onPress={() => setTemplateSheetOpen(true)}
              style={({ pressed }) => [styles.chooseRow, pressed && { opacity: 0.8 }]}
            >
              <View style={styles.fileIcon}>
                <Ionicons name="documents-outline" size={20} color={colors.primaryGlow} />
              </View>
              <View style={{ flex: 1 }}>
                <AppText variant="smallMedium">{t('dropDoc.templateLabel')}</AppText>
                <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 2 }}>
                  {t('dropDoc.templateEmpty')}
                </AppText>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
            </Pressable>
          )}
        </View>

        {/* 3. Model */}
        <View style={styles.section}>
          <AppText variant="eyebrow" color={colors.textSecondary} style={styles.sectionLabel}>
            {`03 · ${t('dropDoc.modelLabel').toUpperCase()}`}
          </AppText>
          <Pressable
            testID="dropdoc-model-picker"
            accessibilityRole="button"
            accessibilityLabel={t('dropDoc.modelLabel')}
            onPress={() => setPickerOpen(true)}
            style={({ pressed }) => [styles.modelCard, pressed && { opacity: 0.85 }]}
          >
            {selectedConfig ? (
              <>
                <ProviderGlyph provider={selectedConfig.provider} />
                <View style={{ flex: 1, gap: 4 }}>
                  <AppText variant="smallMedium" numberOfLines={1}>
                    {selectedConfig.name}
                  </AppText>
                  <AppText variant="mono" color={colors.textSecondary} numberOfLines={1} style={{ fontSize: 10.5 }}>
                    {selectedConfig.model_id}
                  </AppText>
                  <CapabilityChips capabilities={selectedConfig.capabilities} max={3} t={t} />
                </View>
              </>
            ) : (
              <>
                <View style={styles.fileIcon}>
                  <Ionicons name="hardware-chip-outline" size={20} color={colors.primaryGlow} />
                </View>
                <View style={{ flex: 1 }}>
                  <AppText variant="smallMedium">{t('chat.modelUnset')}</AppText>
                  <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 2 }}>
                    {t('dropDoc.modelEmpty')}
                  </AppText>
                </View>
              </>
            )}
            <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
          </Pressable>
        </View>

        {formError ? (
          <View style={styles.errorBanner} testID="dropdoc-form-error">
            <Ionicons name="alert-circle-outline" size={16} color={colors.danger} />
            <AppText variant="small" color={colors.danger} style={{ flex: 1 }}>
              {formError}
            </AppText>
          </View>
        ) : null}

        <Button
          testID="dropdoc-start-button"
          label={starting ? t('dropDoc.starting') : t('dropDoc.start')}
          icon="sparkles-outline"
          size="lg"
          loading={starting}
          disabled={upload.busy}
          onPress={() => void handleStart()}
          fullWidth
          style={{ marginTop: 4 }}
        />
        <View style={styles.hintRow}>
          <Ionicons name="information-circle-outline" size={14} color={colors.textSecondary} />
          <AppText variant="small" color={colors.textSecondary} style={{ flex: 1, fontSize: 12 }}>
            {t('dropDoc.tasksHint')}
          </AppText>
        </View>

        {/* Recent tasks */}
        <View style={{ marginTop: 24 }}>
          <View style={styles.recentHeader}>
            <AppText variant="h3">{t('dropDoc.recentTitle')}</AppText>
            {jobs.length > 0 ? (
              <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 11 }}>
                {jobs.length}
              </AppText>
            ) : null}
          </View>

          {jobsLoading ? (
            <View style={{ gap: 8, marginTop: 10 }}>
              {[0, 1].map((i) => (
                <View key={i} style={styles.jobSkeleton}>
                  <Skeleton width={38} height={38} radius={12} />
                  <View style={{ flex: 1, gap: 8 }}>
                    <Skeleton width="64%" height={12} />
                    <Skeleton width="44%" height={10} />
                  </View>
                </View>
              ))}
            </View>
          ) : jobsError ? (
            <Card style={[styles.inlineError, { marginTop: 10 }]}>
              <Ionicons name="cloud-offline-outline" size={17} color={colors.danger} />
              <AppText variant="small" color={colors.danger} style={{ flex: 1 }}>
                {jobsError}
              </AppText>
              <Button label={t('common.retry')} size="sm" variant="secondary" onPress={() => void loadJobs()} />
            </Card>
          ) : jobs.length === 0 ? (
            <Card style={{ marginTop: 10, alignItems: 'center', paddingVertical: 22 }}>
              <Ionicons name="file-tray-outline" size={24} color={colors.textSecondary} />
              <AppText variant="small" color={colors.textSecondary} align="center" style={{ marginTop: 8, maxWidth: 280 }}>
                {t('dropDoc.emptyRecent')}
              </AppText>
            </Card>
          ) : (
            <View style={{ gap: 8, marginTop: 10 }}>
              {jobs.map((job) => {
                const meta = STATUS_META[job.status];
                const active = isDropDocActive(job.status);
                return (
                  <View key={job.id} style={styles.jobCard}>
                    <Pressable
                      testID={`dropdoc-job-${job.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={job.template_name}
                      onPress={() => router.push(`/drop-doc/${job.id}`)}
                      style={({ pressed }) => [{ gap: 10 }, pressed && { opacity: 0.85 }]}
                    >
                      <View style={styles.jobTop}>
                        <View
                          style={[
                            styles.jobIcon,
                            job.status === 'failed' && { backgroundColor: colors.dangerSoft, borderColor: 'rgba(248,113,113,0.3)' },
                            job.status === 'ready' && { backgroundColor: colors.successSoft, borderColor: 'rgba(110,231,183,0.3)' },
                          ]}
                        >
                          <Ionicons
                            name={meta.icon}
                            size={18}
                            color={
                              job.status === 'failed'
                                ? colors.danger
                                : job.status === 'ready'
                                  ? colors.success
                                  : colors.primaryGlow
                            }
                          />
                        </View>
                        <View style={{ flex: 1 }}>
                          <AppText variant="smallMedium" numberOfLines={1}>
                            {job.template_name}
                          </AppText>
                          <AppText variant="small" color={colors.textSecondary} numberOfLines={1} style={{ marginTop: 2, fontSize: 12 }}>
                            {job.source_file.original_name} → {job.template_name}
                          </AppText>
                        </View>
                        <Badge label={t(meta.labelKey)} tone={meta.tone} compact />
                      </View>
                      {active ? (
                        <View style={[styles.jobProgressRow, { paddingRight: 76 }]}>
                          <Shimmer height={3} style={{ flex: 1 }} />
                        </View>
                      ) : (
                        <View style={styles.jobMetaRow}>
                          <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10.5 }}>
                            {formatRelative(job.updated_at, t)}
                          </AppText>
                          <View style={{ flex: 1 }} />
                          <AppText style={{ color: colors.primaryGlow, fontFamily: fonts.medium, fontSize: 12 }}>
                            {job.status === 'ready' ? t('dropDoc.openResult') : t('common.open')}
                          </AppText>
                          <Ionicons name="chevron-forward" size={14} color={colors.primaryGlow} />
                        </View>
                      )}
                    </Pressable>
                    {active ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t('activity.stop')}
                        onPress={() => void handleCancelJob(job)}
                        style={[styles.stopJobBtn, { position: 'absolute', right: 12, bottom: 9 }]}
                      >
                        <Ionicons name="stop-circle-outline" size={13} color={colors.danger} />
                        <AppText style={{ color: colors.danger, fontFamily: fonts.medium, fontSize: 11 }}>
                          {t('activity.stop')}
                        </AppText>
                      </Pressable>
                    ) : null}
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>

      <ModelPickerSheet
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        configs={configs}
        loading={modelsLoading}
        error={modelsError}
        selectedId={selectedId}
        onSelect={(cfg) => selectModel(cfg.id)}
        onRetry={() => void loadModels(selectedId)}
      />
      <TemplatePickerSheet
        visible={templateSheetOpen}
        onClose={() => setTemplateSheetOpen(false)}
        templates={templates}
        selectedId={selectedTemplateId}
        onSelect={(tpl) => setSelectedTemplateId(tpl.id)}
        onManage={() => router.push('/settings/custom-doc')}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: {
    paddingHorizontal: 16,
    paddingTop: 2,
    paddingBottom: 22,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 2,
    marginBottom: 10,
  },
  stepItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stepCircle: {
    width: 19,
    height: 19,
    borderRadius: 10,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepCircleDone: {
    backgroundColor: colors.primarySoft,
    borderColor: colors.primaryBorder,
  },
  stepNumber: {
    fontFamily: fonts.monoBold,
    fontSize: 9.5,
    color: colors.textSecondary,
  },
  stepLine: {
    flex: 1,
    height: 1,
    backgroundColor: colors.border,
  },
  section: {
    marginBottom: 11,
  },
  sectionLabel: {
    marginBottom: 5,
    marginLeft: 1,
    fontSize: 9,
  },
  dropzone: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.primaryBorder,
    borderRadius: radii.md,
    backgroundColor: colors.primarySofter,
    paddingHorizontal: 11,
    paddingVertical: 10,
  },
  dropzoneIcon: {
    width: 34,
    height: 34,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  uploadingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 12,
    justifyContent: 'center',
  },
  fileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 9,
  },
  fileIcon: {
    width: 34,
    height: 34,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  templateCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 9,
  },
  swapIcon: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  templateActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
  },
  skeletonCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  emptyCard: {
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderColor: 'rgba(248,113,113,0.3)',
  },
  chooseRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 9,
  },
  modelCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 9,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radii.sm,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
    marginBottom: 10,
  },
  hintRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    marginTop: 10,
    paddingHorizontal: 4,
  },
  recentHeader: {
    marginTop: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  jobCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 9,
    gap: 7,
  },
  jobTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  jobIcon: {
    width: 32,
    height: 32,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  jobProgressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  progressTrack: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.elevated,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: colors.primary,
    borderRadius: 2,
  },
  stopJobBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    height: 28,
    paddingHorizontal: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
  },
  jobMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  jobSkeleton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 9,
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
});
