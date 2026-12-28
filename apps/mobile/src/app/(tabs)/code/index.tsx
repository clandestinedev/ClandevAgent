import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { ActivityButton } from '@/components/ui/ActivityButton';
import { AppText } from '@/components/ui/AppText';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { Badge } from '@/components/ui/Card';
import { Button, IconButton } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { Skeleton } from '@/components/ui/Shimmer';
import { useI18n } from '@/i18n';
import { codeApi } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { formatRelative } from '@/lib/format';
import { useToast } from '@/store/toast';
import { colors, fonts, radii } from '@/theme';
import type { CodeProject, Starter } from '@/types/api';
import { useModelConfigs } from '@/hooks/useModelConfigs';

export default function CodeProjectsScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const { showToast } = useToast();
  const [projects, setProjects] = useState<CodeProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [toDelete, setToDelete] = useState<CodeProject | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [starter, setStarter] = useState('web');
  const [templates,setTemplates]=useState<Starter[]>([]);
  const [query,setQuery]=useState('');
  const [category,setCategory]=useState('');
  const [templateError,setTemplateError]=useState('');
  const models=useModelConfigs();
  const requestId=useRef('');
  const selected=templates.find(item=>item.id===starter);
  const filtered=templates.filter(item=>(!category || item.category===category) &&
    [item.name,item.language,item.category,item.description].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const loadTemplates=async ()=>{
    setTemplateError('');
    try { setTemplates(await codeApi.listTemplates()); }
    catch(error){ setTemplateError(describeError(error,t)); }
  };
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(
    async (refresh = false) => {
      if (refresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        setProjects(await codeApi.listProjects());
      } catch (err) {
        setError(describeError(err, t, 'code.loadError'));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [t],
  );

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const openCreate = () => {
    setName('');
    setDescription('');
    setStarter('web');
    setCategory('');
    setQuery('');
    requestId.current=Date.now()+'-'+Math.random().toString(36).slice(2);
    if (!templates.length) void loadTemplates();
    void models.load();
    setFormError(null);
    setCreateOpen(true);
  };

  const createProject = async () => {
    if (creatingRef.current) return;
    if (!selected) return;
    if (!name.trim() || /[\x00-\x1f]/.test(name)) {
      setFormError(t('code.nameError'));
      return;
    }
    if (starter==='ai' && (!description.trim() || !models.selectedConfig)) {
      setFormError(!description.trim() ? t('code.brief') : t('chat.errorNoConfig'));
      return;
    }
    creatingRef.current = true;
    setCreating(true);
    setFormError(null);
    try {
      const project = await codeApi.createProject({
        name: name.trim(),
        description: description.trim(),
        template: starter,
        request_id: requestId.current,
      });
      setCreateOpen(false);
      if (starter==='ai' && models.selectedConfig) {
        try {
          await codeApi.createAgentRun(project.id,{prompt:description.trim(),model_config_id:models.selectedConfig.id});
        } catch(error) {
          showToast(t('code.created')+' '+describeError(error,t),'danger');
          router.push({pathname:'/code/[id]',params:{id:project.id,brief:'1'}});
          return;
        }
      }
      showToast(t('code.created'), 'success');
      router.push(`/code/${project.id}`);
    } catch (err) {
      setFormError(describeError(err, t));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await codeApi.deleteProject(toDelete.id);
      setProjects((prev) => prev.filter((p) => p.id !== toDelete.id));
      showToast(t('code.deleted'), 'success');
      setToDelete(null);
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Screen topInset testID="code-projects-screen">
      <PageHeader
        compact
        eyebrow={t('code.eyebrow')}
        title={t('tabs.code')}
        right={<ActivityButton compact />}
      />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void load(true)}
            tintColor={colors.primaryGlow}
            colors={[colors.primary]}
          />
        }
      >
        {!loading && !error && projects.length>0 && <Button
          testID="new-project-button"
          label={t('code.newProject')}
          icon="add"
          onPress={openCreate}
          fullWidth
          style={{ marginBottom: 10 }}
        />}

        {loading ? (
          <View style={{ gap: 7 }}>
            {[0, 1, 2].map((i) => (
              <View key={i} style={styles.skeletonCard}>
                <Skeleton width={34} height={34} radius={10} />
                <View style={{ flex: 1, gap: 6 }}>
                  <Skeleton width="56%" height={12} />
                  <Skeleton width="86%" height={9} />
                  <Skeleton width="34%" height={8} />
                </View>
              </View>
            ))}
          </View>
        ) : error ? (
          <EmptyState
            icon="cloud-offline-outline"
            title={t('common.error')}
            body={error}
            action={<Button label={t('common.retry')} icon="refresh-outline" onPress={() => void load()} fullWidth />}
          />
        ) : projects.length === 0 ? (
          <EmptyState
            icon="code-slash-outline"
            title={t('code.emptyTitle')}
            body={t('code.emptyBody')}
            action={<Button testID="new-project-button" label={t('code.newProject')} icon="add" onPress={openCreate} fullWidth />}
          />
        ) : (
          <View style={{ gap: 7 }}>
            <AppText variant="eyebrow" color={colors.textSecondary} style={{ marginLeft: 2 }}>
              {t('code.eyebrow')}
            </AppText>
            {projects.map((project) => (
              <View key={project.id} style={styles.projectCard}>
                <Pressable
                  testID={`project-card-${project.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={project.name}
                  onPress={() => router.push(`/code/${project.id}`)}
                  style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }, pressed && { opacity: 0.84 }]}
                >
                  <View style={styles.projectIcon}>
                    <Ionicons name="folder-open-outline" size={17} color={colors.primaryGlow} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <AppText variant="bodyMedium" numberOfLines={1} style={{ fontSize: 14 }}>
                      {project.name}
                    </AppText>
                    {project.description ? (
                      <AppText variant="small" color={colors.textSecondary} numberOfLines={1} style={{ marginTop: 1, fontSize: 12 }}>
                        {project.description}
                      </AppText>
                    ) : null}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 5 }}>
                      <Badge label={t('code.filesCount', { count: project.file_count })} tone="neutral" compact />
                      <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10.5 }}>
                        {formatRelative(project.updated_at, t)}
                      </AppText>
                    </View>
                  </View>
                </Pressable>
                <IconButton
                  testID={`project-delete-${project.id}`}
                  icon="trash-outline"
                  size={32}
                  variant="ghost"
                  color={colors.textSecondary}
                  accessibilityLabel={t('common.delete')}
                  onPress={() => setToDelete(project)}
                />
                <Ionicons name="chevron-forward" size={15} color={colors.textSecondary} />
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      <BottomSheet
        visible={createOpen}
        onClose={() => {
          if (!creating) setCreateOpen(false);
        }}
        title={t('code.createTitle')}
        subtitle={t('code.subtitle')}
        testID="create-project-sheet"
        footer={
          <Button
            testID="create-project-submit"
            label={creating ? t('code.creating') : t('code.create')}
            icon="add"
            loading={creating}
            disabled={!selected}
            onPress={() => void createProject()}
            fullWidth
          />
        }
      >
        <View style={{ gap: 10, marginTop: 2 }}>
          <Input
            testID="project-name-input"
            label={t('code.nameLabel')}
            placeholder={t('code.namePlaceholder')}
            value={name}
            onChangeText={(text) => {
              setName(text);
              if (formError) setFormError(null);
            }}
            leftIcon="folder-open-outline"
            maxLength={160}
            error={formError}
          />
          <Input
            label={t('code.descriptionLabel')}
            placeholder={t(starter==='ai'?'code.brief':'code.descriptionPlaceholder')}
            value={description}
            onChangeText={setDescription}
            multiline
            optionalLabel={starter==='ai'?undefined:t('common.optional')}
            inputStyle={{ minHeight: 70 }}
            maxLength={2000}
          />
          <View>
            <AppText variant="smallMedium" style={{ marginBottom: 6 }}>
              {t('code.starterLabel')} · {selected?.name}
            </AppText>
            <View style={{ gap: 6 }}>
              {starter==='ai' && <>
                <AppText variant="small">{models.error || t('code.brief')}</AppText>
                {models.configs.map(model=><Button key={model.id} label={model.name}
                  variant={model.id===models.selectedId?'primary':'secondary'} onPress={()=>models.select(model.id)}/>)}
                {models.error && <Button label={t('common.retry')} onPress={()=>void models.load()}/>}
              </>}
              <Input value={query} onChangeText={setQuery} leftIcon="search" autoCapitalize="none"
                accessibilityLabel={t('code.templateSearch')} placeholder={t('code.templateSearch')}/>
              <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={{gap:6}}>
                {['',...new Set(templates.map(item=>item.category))].map(cat=>
                  <Button key={cat} label={cat || t('code.all')} variant={cat===category?'primary':'secondary'}
                    onPress={()=>setCategory(cat)} style={{height:44}}/>)}
              </ScrollView>
              {templateError ? <>
                <AppText color={colors.danger}>{templateError}</AppText>
                <Button label={t('common.retry')} onPress={()=>void loadTemplates()}/>
              </> : !templates.length ? <Skeleton height={60} width="100%" /> :
                !filtered.length ? <AppText>{t('code.noMatches')}</AppText> : null}
              {filtered.map((item) => {
                const active = starter === item.id;
                return (
                  <Pressable
                    key={item.id}
                    testID={`starter-${item.id}`}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active }}
                    onPress={() => {setStarter(item.id); setFormError(null);}}
                    style={({ pressed }) => [styles.starterRow, active && styles.starterRowActive, pressed && { opacity: 0.82 }]}
                  >
                    <View style={[styles.starterIcon, active && { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder }]}>
                      <Ionicons name={item.icon in Ionicons.glyphMap ? item.icon as keyof typeof Ionicons.glyphMap : 'code-slash-outline'} size={16} color={active ? colors.primaryGlow : colors.textSecondary} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <AppText variant="smallMedium">{item.name}</AppText>
                      <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 12, marginTop: 2 }}>
                        {item.description} · {item.preview ? t('code.browser') : t('code.source')}
                        {active ? '\n'+item.build : ''}
                      </AppText>
                    </View>
                    <Ionicons
                      name={active ? 'radio-button-on' : 'radio-button-off'}
                      size={18}
                      color={active ? colors.primaryGlow : colors.textSecondary}
                    />
                  </Pressable>
                );
              })}
            </View>
          </View>
        </View>
      </BottomSheet>

      <ConfirmDialog
        visible={!!toDelete}
        title={t('code.deleteTitle')}
        body={t('code.deleteBody', { name: toDelete?.name || '' })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleting}
        onCancel={() => setToDelete(null)}
        onConfirm={() => void confirmDelete()}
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
  projectCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 9,
  },
  projectIcon: {
    width: 34,
    height: 34,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skeletonCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    padding: 9,
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  starterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 9,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.elevated,
  },
  starterRowActive: {
    borderColor: colors.primaryBorder,
    backgroundColor: colors.primarySofter,
  },
  starterIcon: {
    width: 30,
    height: 30,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  formFont: {
    fontFamily: fonts.medium,
  },
});
