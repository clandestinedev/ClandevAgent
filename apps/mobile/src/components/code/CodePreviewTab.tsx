import { Ionicons } from '@expo/vector-icons';
import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { PreviewFrame } from '@/components/code/PreviewFrame';
import { AppText } from '@/components/ui/AppText';
import { Badge } from '@/components/ui/Card';
import { Button, IconButton } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { useI18n } from '@/i18n';
import { composeLivePreview } from '@/lib/preview';
import { colors, radii } from '@/theme';
import type { CodeChangeSet, ProjectFile } from '@/types/api';

export function CodePreviewTab({
  projectName,
  files,
  previewKey,
  onReload,
  onFullscreen,
  onExport,
  exporting,
  onAddFile,
  activeChangeset,
}: {
  projectName: string;
  files: ProjectFile[];
  previewKey: number;
  onReload: () => void;
  onFullscreen: () => void;
  onExport: () => void;
  exporting: boolean;
  onAddFile: () => void;
  activeChangeset: CodeChangeSet | null;
}) {
  const { t } = useI18n();
  const html = useMemo(
    () => composeLivePreview(files.map((f) => ({ path: f.path, content: f.content }))),
    [files],
  );
  const proposed = activeChangeset && activeChangeset.status === 'proposed';

  return (
    <View style={{ flex: 1 }} testID="code-preview-tab">
      <View style={styles.toolbar}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1 }}>
          <AppText numberOfLines={1} style={{flex:1,color:colors.primaryGlow}}>{projectName}</AppText>
          <AppText variant="small" color={colors.textSecondary} numberOfLines={1} style={{ flex: 1, fontSize: 12 }}>
            {t('code.preview.subtitle')}
          </AppText>
        </View>
        <IconButton
          testID="preview-tab-reload"
          icon="refresh-outline"
          size={34}
          variant="surface"
          accessibilityLabel={t('code.preview.reload')}
          onPress={onReload}
        />
      </View>

      {proposed ? (
        <View style={styles.pendingNote}>
          <Ionicons name="time-outline" size={14} color={colors.warning} />
          <AppText variant="small" color={colors.warning} style={{ flex: 1, fontSize: 12 }}>
            {t('code.agent.previewLiveHint')}
          </AppText>
        </View>
      ) : null}

      <View style={styles.frameWrap}>
        {html ? (
          <PreviewFrame key={previewKey} html={html} reloadKey={previewKey} title={`${projectName} preview`} style={{ flex: 1 }} />
        ) : (
          <EmptyState
            icon="globe-outline"
            title={t('code.preview.emptyTitle')}
            body={t('code.preview.emptyBody')}
            action={
              <Button
                label={t('code.workspace.addFile')}
                icon="add"
                variant="secondary"
                size="sm"
                onPress={onAddFile}
              />
            }
            style={{ paddingTop: 32 }}
          />
        )}
      </View>

      <View style={styles.footer}>
        <View style={styles.footerRow}>
          <Ionicons name="shield-checkmark-outline" size={13} color={colors.primaryGlow} />
          <AppText variant="small" color={colors.textSecondary} style={{ flex: 1, fontSize: 11.5 }}>
            {t('code.preview.sandboxNote')}
          </AppText>
        </View>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <Button
            testID="preview-tab-fullscreen"
            label={t('code.agent.fullscreen')}
            icon="expand-outline"
            variant="secondary"
            size="sm"
            onPress={onFullscreen}
            style={{ flex: 1 }}
          />
          <Button
            testID="preview-tab-export"
            label={t('code.workspace.exportZip')}
            icon="download-outline"
            variant="secondary"
            size="sm"
            loading={exporting}
            disabled={exporting}
            onPress={onExport}
            style={{ flex: 1 }}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 6,
  },
  pendingNote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    marginHorizontal: 12,
    marginBottom: 6,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: radii.sm,
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: 'rgba(251,191,107,0.3)',
  },
  frameWrap: {
    flex: 1,
    marginHorizontal: 12,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: '#0B0B0F',
    overflow: 'hidden',
  },
  footer: {
    paddingHorizontal: 12,
    paddingTop: 7,
    paddingBottom: 8,
    gap: 6,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
  },
});
