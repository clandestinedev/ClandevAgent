import { Ionicons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import { Input } from '@/components/ui/Input';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Badge } from '@/components/ui/Card';
import { Button, IconButton } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { useI18n } from '@/i18n';
import { formatBytes } from '@/lib/format';
import type { LiveCodeStream } from '@/hooks/useCodeAgent';
import { colors, fonts, radii } from '@/theme';
import type { CodeAgentRun, CodeChange, CodeChangeSet, ProjectFile } from '@/types/api';

function fileIcon(path: string): keyof typeof Ionicons.glyphMap {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  if (ext === 'html' || ext === 'htm') return 'globe-outline';
  if (ext === 'css') return 'color-palette-outline';
  if (ext === 'md' || ext === 'txt') return 'document-text-outline';
  if (ext === 'json') return 'document-text-outline';
  if (ext === 'py') return 'terminal-outline';
  return 'code-slash-outline';
}

interface Entry {
  path: string;
  file?: ProjectFile;
  pseudo?: boolean;
  working: boolean;
  change?: CodeChange;
  changeSetId?: string;
}

export function CodeFilesTab({
  files,
  activeChangeset,
  latestRun,
  workingFiles,
  liveStream,
  onOpenFile,
  onAddFile,
  onDeleteFile,
  onRename,
  onOpenDiff,
  onGoChat,
}: {
  files: ProjectFile[];
  activeChangeset: CodeChangeSet | null;
  latestRun: CodeAgentRun | null;
  workingFiles: string[];
  liveStream: LiveCodeStream | null;
  onOpenFile: (file: ProjectFile) => void;
  onAddFile: () => void;
  onDeleteFile: (file: ProjectFile) => void;
  onRename: (file: ProjectFile) => void;
  onOpenDiff: (cs: CodeChangeSet) => void;
  onGoChat: () => void;
}) {
  const { t } = useI18n();
  const [query,setQuery] = useState('');
  const [closed,setClosed] = useState<string[]>([]);
  const active = latestRun?.status === 'queued' || latestRun?.status === 'running';
  const proposed = activeChangeset && activeChangeset.status === 'proposed' ? activeChangeset : null;

  const entries = useMemo<Entry[]>(() => {
    const paths = new Set(files.map((f) => f.path));
    const list: Entry[] = files.map((file) => {
      const change = proposed?.changes.find((c) => c.path === file.path);
      const working = active && (workingFiles.includes(file.path) || liveStream?.path === file.path);
      return { path: file.path, file, working, change, changeSetId: proposed?.id };
    });
    if (proposed) {
      for (const change of proposed.changes) {
        if (change.action === 'create' && !paths.has(change.path)) {
          const working = active && (workingFiles.includes(change.path) || liveStream?.path === change.path);
          list.push({ path: change.path, pseudo: true, working, change, changeSetId: proposed.id });
        }
      }
    }
    if (active && liveStream?.action === 'create' && !paths.has(liveStream.path) && !list.some((e) => e.path === liveStream.path)) {
      list.push({ path: liveStream.path, pseudo: true, working: true, changeSetId: proposed?.id });
    }
    return list.sort((a, b) => {
      return a.path.localeCompare(b.path);
    });
  }, [files, proposed, active, workingFiles, liveStream]);

  const changedCount = proposed?.changes.length || 0;
  const rows = useMemo(() => {
    const result: (Entry & {folder?: boolean; depth:number; match?:string})[] = [];
    const seen = new Set<string>();
    const q = query.trim().toLowerCase();
    for (const entry of entries) {
      const parts = entry.path.split('/');
      const source = entry.file?.content ?? entry.change?.new_content ?? '';
      const index = q ? source.toLowerCase().indexOf(q) : -1;
      if (q && index < 0 && !entry.path.toLowerCase().includes(q)) continue;
      let hidden = false;
      for (let depth=0; !q && depth<parts.length-1; depth++) {
        const path = parts.slice(0,depth+1).join('/');
        if (!seen.has(path)) result.push({path,depth,folder:true,working:false});
        seen.add(path);
        if (closed.includes(path)) { hidden=true; break; }
      }
      if (!hidden) result.push({...entry,depth:q ? 0 : parts.length-1,match:index<0 ? undefined :
        source.slice(0,index).split('\n').length + ' · ' + source.slice(Math.max(0,index-25),index+60).trim()});
    }
    return result;
  },[entries,query,closed]);

  return (
    <View style={{ flex: 1 }} testID="code-files-tab">
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <AppText variant="smallMedium" style={{ fontSize: 13.5 }}>
            {t('code.workspace.explorerTitle')}
          </AppText>
          <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 11.5, marginTop: 1 }}>
            {t('code.filesCount', { count: files.length })}
            {changedCount > 0 ? ` · ${t('code.agent.changedCount', { count: changedCount })}` : ''}
          </AppText>
        </View>
        <Button
          testID="files-add-button"
          label={t('code.workspace.addFile')}
          icon="add"
          size="sm"
          onPress={onAddFile}
        />
      </View>

      <Input value={query} onChangeText={setQuery} placeholder={t('code.workspace.searchFiles')}
        accessibilityLabel={t('code.workspace.searchFiles')} leftIcon="search" autoCapitalize="none"
        containerStyle={{marginHorizontal:14, marginBottom:4}} />
      {proposed && activeChangeset?.requires_approval ? (
        <View style={styles.approvalNote}>
          <Ionicons name="alert-circle-outline" size={15} color={colors.warning} />
          <AppText variant="small" color={colors.warning} style={{ flex: 1, fontSize: 12 }}>
            {t('code.agent.approvalRequiredShort')} · {t('code.agent.waitingApprovalHint')}
          </AppText>
        </View>
      ) : null}

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {rows.length === 0 ? (
          <EmptyState
            icon="folder-open-outline"
            title={t('code.workspace.noFile')}
            body={t('code.workspace.newFileHint')}
            compact
          />
        ) : (
          <View style={{ gap: 6 }}>
            {rows.map((entry) => {
              const marginLeft = 12 * Math.min(4,entry.depth);
              if (entry.folder) return (
                <Pressable key={'dir:'+entry.path} accessibilityRole="button" accessibilityState={{expanded:!closed.includes(entry.path)}}
                  onPress={()=>setClosed(old=>old.includes(entry.path) ? old.filter(p=>p!==entry.path) : [...old,entry.path])}
                  style={{marginLeft,flexDirection:'row',gap:8,alignItems:'center',minHeight:44}}>
                  <Ionicons name={closed.includes(entry.path)?'chevron-forward':'chevron-down'} color={colors.primaryGlow} size={16}/>
                  <AppText variant="mono" style={{flex:1}}>{entry.path.split('/').pop()}</AppText>
                </Pressable>
              );
              const change = entry.change;
              const action = change?.action;
              return (
                <View
                  key={entry.path}
                  testID={`files-entry-${entry.path}`}
                  style={[styles.row, {marginLeft}, entry.working && styles.rowWorking, action === 'delete' && styles.rowDanger]}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={entry.path}
                    onPress={() => {
                      if (entry.file) onOpenFile(entry.file);
                      else if (proposed) onOpenDiff(proposed);
                      else if (active) onGoChat();
                    }}
                    style={({ pressed }) => [styles.rowMain, pressed && { opacity: 0.8 }]}
                  >
                    <View style={[styles.iconWrap, entry.working && { backgroundColor: colors.primarySoft }]}>
                      {entry.working ? (
                        <ActivityIndicator size="small" color={colors.primaryGlow} style={{ transform: [{ scale: 0.75 }] }} />
                      ) : (
                        <Ionicons
                          name={fileIcon(entry.path)}
                          size={18}
                          color={action === 'delete' ? colors.danger : colors.primaryGlow}
                        />
                      )}
                    </View>
                    <View style={{ flex: 1, gap: 3 }}>
                      <AppText variant="mono" color={colors.text} numberOfLines={1} style={{ fontSize: 12 }}>
                        {query.trim() ? entry.path : entry.path.split('/').pop()}
                      </AppText>
                      {entry.match && <AppText variant="mono" numberOfLines={2} style={{fontSize:11}}>{entry.match}</AppText>}
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                        <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5 }}>
                          {entry.file ? entry.file.language.toUpperCase() : t('code.agent.fileStaged').toUpperCase()}
                        </AppText>
                        {entry.working ? (
                          <Badge label={t('code.agent.fileWorking')} tone="primary" icon="sync-outline" compact />
                        ) : null}
                        {action === 'create' ? (
                          <Badge
                            label={`${t('code.agent.fileCreated')} · ${t('code.agent.fileStaged')}`}
                            tone="success"
                            icon="add-circle-outline"
                            compact
                          />
                        ) : null}
                        {action === 'update' ? (
                          <Badge
                            label={`${t('code.agent.fileModified')} · ${t('code.agent.fileStaged')}`}
                            tone="warning"
                            icon="create-outline"
                            compact
                          />
                        ) : null}
                        {action === 'delete' ? (
                          <Badge
                            label={t('code.agent.fileDeleted')}
                            tone="danger"
                            icon="trash-outline"
                            compact
                          />
                        ) : null}
                        {entry.file ? (
                          <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5 }}>
                            {formatBytes(entry.file.content.length)}
                          </AppText>
                        ) : null}
                      </View>
                      {entry.pseudo && action === 'create' ? (
                        <AppText variant="small" color={colors.primaryGlow} style={{ fontSize: 11 }}>
                          {t('code.agent.stagedBanner')}
                        </AppText>
                      ) : null}
                      {action === 'delete' && !entry.pseudo ? (
                        <AppText variant="small" color={colors.warning} style={{ fontSize: 11 }}>
                          {t('code.agent.deleteFileBlocked')}
                        </AppText>
                      ) : null}
                    </View>
                    <Ionicons
                      name={entry.pseudo ? 'git-compare-outline' : 'chevron-forward'}
                      size={17}
                      color={colors.textSecondary}
                    />
                  </Pressable>
                  {entry.file && !entry.working && <IconButton icon="pencil-outline" variant="ghost" size={38}
                    accessibilityLabel={t('code.workspace.move')} onPress={()=>onRename(entry.file!)} />}
                  {entry.file && !entry.working ? (
                    <IconButton
                      testID={`files-delete-${entry.path}`}
                      icon="trash-outline"
                      size={32}
                      variant="ghost"
                      color={action === 'delete' ? colors.border : colors.textSecondary}
                      disabled={action === 'delete'}
                      accessibilityLabel={t('common.delete')}
                      onPress={() => {
                        if (entry.file) onDeleteFile(entry.file);
                      }}
                    />
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 2,
    paddingBottom: 7,
  },
  approvalNote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    marginHorizontal: 12,
    marginBottom: 6,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: radii.sm,
    backgroundColor: colors.warningSoft,
    borderWidth: 1,
    borderColor: 'rgba(251,191,107,0.3)',
  },
  scroll: {
    paddingHorizontal: 12,
    paddingBottom: 16,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingLeft: 8,
    paddingRight: 4,
    paddingVertical: 6,
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  rowWorking: {
    borderColor: colors.primaryBorder,
    backgroundColor: colors.primarySofter,
  },
  rowDanger: {
    borderColor: 'rgba(248,113,113,0.35)',
  },
  iconWrap: {
    width: 30,
    height: 30,
    borderRadius: radii.sm,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
