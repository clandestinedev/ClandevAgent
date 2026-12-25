import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { PreviewFrame } from '@/components/code/PreviewFrame';
import { AppText } from '@/components/ui/AppText';
import { Badge } from '@/components/ui/Card';
import { Button, IconButton } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { Skeleton } from '@/components/ui/Shimmer';
import { useI18n } from '@/i18n';
import { codeApi } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { composeLivePreview } from '@/lib/preview';
import { colors, radii } from '@/theme';
import type { CodeProject, ProjectFile } from '@/types/api';

export default function LivePreviewScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const projectId = String(params.id || '');
  const router = useRouter();
  const { t } = useI18n();
  const [project, setProject] = useState<CodeProject | null>(null);
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(
    async (soft = false) => {
      if (soft) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const [proj, list] = await Promise.all([codeApi.getProject(projectId), codeApi.listFiles(projectId)]);
        setProject(proj);
        setFiles(list);
        setReloadKey((k) => k + 1);
      } catch (err) {
        setError(describeError(err, t));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [projectId, t],
  );

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const html = useMemo(() => composeLivePreview(files.map((f) => ({ path: f.path, content: f.content }))), [files]);

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace(`/code/${projectId}`);
  };

  const header = (
    <PageHeader
      compact
      onBack={goBack}
      eyebrow={t('code.eyebrow')}
      title={t('code.preview.title')}
      right={
        refreshing ? (
          <View style={styles.reloadBtn}>
            <ActivityIndicator size="small" color={colors.primaryGlow} />
          </View>
        ) : (
          <IconButton
            testID="preview-reload-button"
            icon="refresh-outline"
            accessibilityLabel={t('code.preview.reload')}
            onPress={() => void load(true)}
          />
        )
      }
    />
  );

  if (loading) {
    return (
      <Screen topInset testID="live-preview-screen">
        {header}
        <View style={{ paddingHorizontal: 14, gap: 8, paddingTop: 6 }}>
          <Skeleton width="100%" height={30} radius={10} />
          <Skeleton width="100%" height={400} radius={14} />
        </View>
      </Screen>
    );
  }

  if (error) {
    return (
      <Screen topInset testID="live-preview-screen">
        {header}
        <EmptyState
          icon="cloud-offline-outline"
          title={t('code.preview.errorTitle')}
          body={error}
          action={<Button label={t('common.retry')} icon="refresh-outline" onPress={() => void load()} fullWidth />}
        />
      </Screen>
    );
  }

  if (!html) {
    return (
      <Screen topInset testID="live-preview-screen">
        {header}
        <EmptyState
          icon="globe-outline"
          title={t('code.preview.emptyTitle')}
          body={t('code.preview.emptyBody')}
          action={
            <Button
              label={t('code.preview.backToEditor')}
              icon="code-slash-outline"
              onPress={goBack}
              fullWidth
            />
          }
        />
      </Screen>
    );
  }

  return (
    <Screen topInset testID="live-preview-screen">
      {header}
      <View style={styles.infoRow}>
        <Badge label={project?.name || 'Project'} tone="primary" icon="globe-outline" />
        <AppText variant="small" color={colors.textSecondary} style={{ flex: 1, fontSize: 12 }} numberOfLines={1}>
          {t('code.preview.subtitle')}
        </AppText>
      </View>

      <PreviewFrame key={reloadKey} html={html} reloadKey={reloadKey} title={`${project?.name || 'Project'} preview`} style={styles.frame} />

      <View style={styles.footer}>
        <View style={styles.footerRow}>
          <Ionicons name="shield-checkmark-outline" size={13} color={colors.primaryGlow} />
          <AppText variant="small" color={colors.textSecondary} style={{ flex: 1, fontSize: 12 }}>
            {t('code.preview.sandboxNote')}
          </AppText>
        </View>
        <Button
          label={t('code.preview.backToEditor')}
          icon="code-slash-outline"
          variant="secondary"
          size="sm"
          onPress={goBack}
          fullWidth
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  reloadBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 14,
    paddingBottom: 7,
  },
  frame: {
    flex: 1,
    marginHorizontal: 12,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: '#0B0B0F',
  },
  footer: {
    paddingHorizontal: 12,
    paddingTop: 7,
    paddingBottom: 9,
    gap: 7,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
  },
});
