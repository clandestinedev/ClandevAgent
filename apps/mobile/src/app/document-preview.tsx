import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Badge, Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { Skeleton } from '@/components/ui/Shimmer';
import { useI18n } from '@/i18n';
import { templateApi } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { downloadOrShare } from '@/lib/files';
import { formatBytes } from '@/lib/format';
import { useToast } from '@/store/toast';
import { colors, fonts, radii, shadows } from '@/theme';
import type { DocumentTemplate, TemplateBlock } from '@/types/api';

const PLACEHOLDER_RE = /\{\{[^{}\n]{1,80}\}\}|\[\[[^\[\]\n]{1,80}\]\]|<<[^<>\n]{1,80}>>|\{[A-Za-z_][A-Za-z0-9_ ]{0,40}\}|_{3,}/g;

function HighlightedText({ text, style }: { text: string; style?: object }) {
  const parts = text.split(PLACEHOLDER_RE);
  const matches = text.match(PLACEHOLDER_RE) || [];
  const nodes: React.ReactNode[] = [];
  parts.forEach((part, index) => {
    if (part) {
      nodes.push(
        <AppText key={`p-${index}`} style={style}>
          {part}
        </AppText>,
      );
    }
    if (matches[index]) {
      nodes.push(
        <AppText
          key={`m-${index}`}
          style={[
            style,
            {
              color: colors.primaryGlow,
              fontFamily: fonts.monoMedium,
              backgroundColor: colors.primarySoft,
              fontSize: 12.5,
            },
          ]}
        >
          {` ${matches[index]} `}
        </AppText>,
      );
    }
  });
  return <AppText style={[{ flex: 1, fontSize: 14, lineHeight: 21 }, style]}>{nodes}</AppText>;
}

function BlockView({ block }: { block: TemplateBlock }) {
  const { t } = useI18n();
  if (block.kind === 'heading') {
    return (
      <AppText variant="h2" style={{ marginTop: 5, marginBottom: 5, fontSize: 17 }}>
        {block.text}
      </AppText>
    );
  }
  if (block.kind === 'table_cell') {
    return (
      <View style={styles.tableRow}>
        <Ionicons name="grid-outline" size={14} color={colors.textSecondary} style={{ marginTop: 4 }} />
        <HighlightedText text={block.text} style={{ fontSize: 13.5 }} />
        <Badge label={t('documentPreview.tableTag')} tone="neutral" compact />
      </View>
    );
  }
  if (block.kind === 'list') {
    return (
      <View style={styles.listRow}>
        <View style={styles.bullet} />
        <HighlightedText text={block.text.replace(/^[-*+•]\s+/, '')} />
      </View>
    );
  }
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
        <HighlightedText text={block.text} />
      </View>
      {block.placeholder ? (
        <View style={{ flexDirection: 'row' }}>
          <Badge label={t('documentPreview.placeholderTag')} compact icon="code-slash-outline" />
        </View>
      ) : null}
    </View>
  );
}

export default function DocumentPreviewScreen() {
  const params = useLocalSearchParams<{ templateId?: string }>();
  const templateId = params.templateId ? String(params.templateId) : '';
  const router = useRouter();
  const { t } = useI18n();
  const { showToast } = useToast();
  const [template, setTemplate] = useState<DocumentTemplate | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await templateApi.get(templateId);
        if (active) setTemplate(data);
      } catch (err) {
        if (active) setError(describeError(err, t));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateId]);

  const placeholders = useMemo(() => {
    if (!template) return [];
    const set = new Set<string>();
    for (const block of template.structure.blocks) {
      const matches = block.text.match(PLACEHOLDER_RE);
      matches?.forEach((m) => set.add(m));
    }
    return Array.from(set).slice(0, 16);
  }, [template]);

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/settings/custom-doc');
  };

  const downloadOriginal = async () => {
    if (!template) return;
    setDownloading(true);
    try {
      await downloadOrShare(template.file);
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    } finally {
      setDownloading(false);
    }
  };

  const header = (
    <PageHeader
      compact
      onBack={goBack}
      eyebrow={t('documentPreview.templateBadge')}
      title={template?.name || t('documentPreview.title')}
    />
  );

  if (loading) {
    return (
      <Screen topInset testID="document-preview-screen">
        {header}
        <View style={{ paddingHorizontal: 16, gap: 8, paddingTop: 8 }}>
          <Skeleton width="100%" height={88} radius={20} />
          <Skeleton width="100%" height={310} radius={20} />
        </View>
      </Screen>
    );
  }

  if (error || !template) {
    return (
      <Screen topInset testID="document-preview-screen">
        {header}
        <EmptyState
          icon="cloud-offline-outline"
          title={t('documentPreview.notFound')}
          body={error || undefined}
          action={<Button label={t('common.retry')} onPress={goBack} fullWidth />}
        />
      </Screen>
    );
  }

  const blocks = template.structure.blocks;
  return (
    <Screen topInset testID="document-preview-screen">
      {header}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        <Card style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <Badge label={template.category || 'General'} tone="neutral" />
            <Badge label={template.structure.format.toUpperCase()} tone="neutral" />
            {template.is_default ? (
              <Badge label={t('customDoc.defaultBadge')} icon="checkmark-circle-outline" />
            ) : null}
            {template.is_favorite ? <Badge label={t('customDoc.favorite')} tone="warning" icon="star" /> : null}
          </View>
          {template.description ? (
            <AppText variant="small" color={colors.textSecondary}>
              {template.description}
            </AppText>
          ) : null}
          <View style={styles.fileRow}>
            <View style={styles.fileIcon}>
              <Ionicons name="document-text-outline" size={16} color={colors.primaryGlow} />
            </View>
            <View style={{ flex: 1 }}>
              <AppText variant="smallMedium" numberOfLines={1}>
                {template.file.original_name}
              </AppText>
              <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10.5, marginTop: 2 }}>
                {formatBytes(template.file.size_bytes)} · {t('customDoc.blocksCount', { count: blocks.length })}
              </AppText>
            </View>
            <Button
              label={t('common.download')}
              icon="download-outline"
              size="sm"
              variant="secondary"
              loading={downloading}
              onPress={() => void downloadOriginal()}
            />
          </View>
        </Card>

        <View style={styles.hintRow}>
          <Ionicons name="information-circle-outline" size={15} color={colors.textSecondary} />
          <AppText variant="small" color={colors.textSecondary} style={{ flex: 1 }}>
            {t('documentPreview.templateSubtitle')}
          </AppText>
        </View>

        <View style={[styles.paper, shadows.card]} testID="template-preview-paper">
          <AppText variant="eyebrow" color={colors.primaryGlow}>
            {t('customDoc.createdFileHint').toUpperCase()}
          </AppText>
          <AppText variant="h2" style={{ marginTop: 6, marginBottom: 8 }}>
            {template.name}
          </AppText>
          <View style={styles.paperDivider} />
          {blocks.length === 0 ? (
            <EmptyState icon="document-outline" title={t('documentPreview.structureEmpty')} compact />
          ) : (
            <View style={{ gap: 9, marginTop: 9 }}>
              {blocks.map((block) => (
                <BlockView key={block.id} block={block} />
              ))}
            </View>
          )}
        </View>

        {placeholders.length > 0 ? (
          <Card style={{ marginTop: 8 }}>
            <AppText variant="eyebrow" color={colors.textSecondary} style={{ marginBottom: 6 }}>
              {t('documentPreview.placeholdersTitle').toUpperCase()}
            </AppText>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {placeholders.map((token) => (
                <View key={token} style={styles.placeholderChip}>
                  <AppText style={{ color: colors.primaryGlow, fontFamily: fonts.monoMedium, fontSize: 11.5 }}>
                    {token}
                  </AppText>
                </View>
              ))}
            </View>
          </Card>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: {
    paddingHorizontal: 14,
    paddingTop: 2,
    paddingBottom: 22,
  },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.borderSoft,
  },
  fileIcon: {
    width: 30,
    height: 30,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hintRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    marginTop: 9,
    paddingHorizontal: 2,
    marginBottom: 8,
  },
  paper: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 13,
  },
  paperDivider: {
    height: 2,
    width: 38,
    backgroundColor: colors.primary,
    borderRadius: 1,
    marginTop: 3,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  bullet: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.primaryGlow,
    marginTop: 7,
  },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    backgroundColor: colors.elevated,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    padding: 7,
  },
  placeholderChip: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radii.xs,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
});
