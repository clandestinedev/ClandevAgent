import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Badge, Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { Skeleton } from '@/components/ui/Shimmer';
import { useI18n } from '@/i18n';
import { templateApi } from '@/lib/api';
import { describeError } from '@/lib/errors';
import {
  MAX_UPLOAD_BYTES,
  TEMPLATE_EXTENSIONS,
  extOf,
  isAllowed,
  pickDocument,
  type PickedFile,
} from '@/lib/files';
import { formatBytes } from '@/lib/format';
import { useToast } from '@/store/toast';
import { colors, fonts, radii } from '@/theme';
import type { DocumentTemplate } from '@/types/api';

async function buildForm(file: PickedFile, fields?: { name?: string; category?: string; description?: string }): Promise<FormData> {
  const form = new FormData();
  if (Platform.OS === 'web') {
    let blob: Blob;
    if (file.file) blob = file.file;
    else blob = await (await fetch(file.uri)).blob();
    form.append('file', blob, file.name);
  } else {
    form.append('file', { uri: file.uri, name: file.name, type: file.mimeType } as unknown as Blob);
  }
  if (fields?.name !== undefined) form.append('name', fields.name);
  if (fields?.category !== undefined) form.append('category', fields.category);
  if (fields?.description !== undefined) form.append('description', fields.description);
  return form;
}

export default function CustomDocEditScreen() {
  const params = useLocalSearchParams<{ id?: string }>();
  const id = params.id ? String(params.id) : null;
  const editing = !!id;
  const router = useRouter();
  const { t } = useI18n();
  const { showToast } = useToast();

  const [template, setTemplate] = useState<DocumentTemplate | null>(null);
  const [loading, setLoading] = useState(editing);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploadingMany, setUploadingMany] = useState(false);
  const [manyCount, setManyCount] = useState(0);
  const [replacing, setReplacing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const savingRef = useRef(false);
  const replacingRef = useRef(false);
  const deletingRef = useRef(false);

  const loadTemplate = async () => {
    if (!id) return;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await templateApi.get(id);
      setTemplate(data);
      setName(data.name);
      setCategory(data.category === 'General' ? '' : data.category);
      setDescription(data.description);
    } catch (err) {
      setLoadError(describeError(err, t));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (id) void loadTemplate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const validateFile = (file: PickedFile): boolean => {
    if (!isAllowed(file.name, TEMPLATE_EXTENSIONS)) {
      showToast(t('attachments.unsupported'), 'danger');
      return false;
    }
    if (file.size && file.size > MAX_UPLOAD_BYTES) {
      showToast(t('attachments.tooLarge', { size: formatBytes(MAX_UPLOAD_BYTES) }), 'danger');
      return false;
    }
    return true;
  };

  const chooseFile = async () => {
    if (uploadingMany) return;
    try {
      const files = await pickDocument({ template: true, multiple: !editing });
      if (!files.length) return;
      setFormError(null);
      const valid = files.filter(validateFile);
      if (!valid.length) return;
      if (editing && id) {
        await replaceFile(valid[0]);
        return;
      }
      if (valid.length === 1) {
        setPicked(valid[0]);
        if (!name.trim()) {
          setName(valid[0].name.replace(/\.[^.]+$/, '').slice(0, 160));
        }
        return;
      }
      // Quick upload: several files become several templates named after the files.
      setManyCount(valid.length);
      setUploadingMany(true);
      let succeeded = 0;
      let lastError: unknown = null;
      for (const file of valid) {
        try {
          const baseName = file.name.replace(/\.[^.]+$/, '').slice(0, 160) || 'Template';
          await templateApi.create(await buildForm(file, { name: baseName, category: category.trim(), description: '' }));
          succeeded += 1;
        } catch (err) {
          lastError = err;
        }
      }
      setUploadingMany(false);
      if (succeeded > 0) {
        showToast(t('customDoc.createdMany', { count: succeeded }), 'success');
        if (router.canGoBack()) router.back();
        else router.replace('/settings/custom-doc');
      } else {
        showToast(describeError(lastError, t, 'customDoc.loadError'), 'danger');
      }
    } catch (err) {
      setUploadingMany(false);
      if ((err as Error)?.message !== 'permission_denied') {
        showToast(describeError(err, t), 'danger');
      }
    }
  };

  const replaceFile = async (file: PickedFile) => {
    if (!id || replacingRef.current) return;
    replacingRef.current = true;
    setReplacing(true);
    try {
      const updated = await templateApi.replaceFile(id, await buildForm(file));
      setTemplate(updated);
      showToast(t('customDoc.replaced'), 'success');
    } catch (err) {
      showToast(describeError(err, t), 'danger');
    } finally {
      replacingRef.current = false;
      setReplacing(false);
    }
  };

  const submit = async () => {
    if (savingRef.current) return;
    if (!editing && !picked) {
      setFormError(t('customDoc.errorFile'));
      return;
    }
    if (!name.trim()) {
      setFormError(t('customDoc.errorName'));
      return;
    }
    savingRef.current = true;
    setFormError(null);
    setSaving(true);
    try {
      if (editing && id) {
        await templateApi.update(id, {
          name: name.trim(),
          category: category.trim(),
          description: description.trim(),
        });
        showToast(t('customDoc.metaSaved'), 'success');
      } else if (picked) {
        await templateApi.create(
          await buildForm(picked, {
            name: name.trim(),
            category: category.trim(),
            description: description.trim(),
          }),
        );
        showToast(t('customDoc.created'), 'success');
      }
      if (router.canGoBack()) router.back();
      else router.replace('/settings/custom-doc');
    } catch (err) {
      setFormError(describeError(err, t));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const removeTemplate = async () => {
    if (!id || deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    try {
      await templateApi.remove(id);
      showToast(t('customDoc.deleted'), 'success');
      setConfirmDelete(false);
      if (router.canGoBack()) router.back();
      else router.replace('/settings/custom-doc');
    } catch (err) {
      showToast(describeError(err, t), 'danger');
      setConfirmDelete(false);
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  };

  const header = (
    <PageHeader
      compact
      onBack={() => (router.canGoBack() ? router.back() : router.replace('/settings/custom-doc'))}
      eyebrow={t('customDoc.eyebrow')}
      title={editing ? t('customDoc.editTitle') : t('customDoc.uploadTitle')}
    />
  );

  if (editing && loading) {
    return (
      <Screen topInset testID="custom-doc-edit-screen">
        {header}
        <View style={{ paddingHorizontal: 16, gap: 8, paddingTop: 8 }}>
          <Skeleton width="100%" height={56} radius={14} />
          <Skeleton width="100%" height={42} radius={12} />
          <Skeleton width="100%" height={42} radius={12} />
          <Skeleton width="100%" height={92} radius={12} />
        </View>
      </Screen>
    );
  }

  if (editing && loadError) {
    return (
      <Screen topInset testID="custom-doc-edit-screen">
        {header}
        <EmptyState
          icon="cloud-offline-outline"
          title={t('common.error')}
          body={loadError}
          action={<Button label={t('common.retry')} onPress={() => void loadTemplate()} fullWidth />}
        />
      </Screen>
    );
  }

  return (
    <Screen topInset testID="custom-doc-edit-screen">
      {header}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={0}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <AppText variant="small" color={colors.textSecondary} style={{ marginBottom: 9, fontSize: 12 }}>
          {t('customDoc.uploadSubtitle')}
        </AppText>

        {/* File section */}
        <AppText variant="eyebrow" color={colors.textSecondary} style={styles.sectionLabel}>
          {t('customDoc.currentFile').toUpperCase()}
        </AppText>
        {editing && template ? (
          <Card style={styles.fileRow}>
            <View style={styles.fileIcon}>
              {replacing ? (
                <ActivityIndicator size="small" color={colors.primaryGlow} />
              ) : (
                <Ionicons name="document-text-outline" size={17} color={colors.primaryGlow} />
              )}
            </View>
            <View style={{ flex: 1 }}>
              <AppText variant="smallMedium" numberOfLines={1}>
                {template.file.original_name}
              </AppText>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
                <Badge label={(extOf(template.file.original_name) || 'file').toUpperCase()} tone="neutral" compact />
                <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10.5 }}>
                  {formatBytes(template.file.size_bytes)}
                </AppText>
              </View>
            </View>
            <Button
              testID="replace-template-file"
              label={replacing ? t('customDoc.replacing') : t('customDoc.replaceFile')}
              icon="swap-horizontal"
              variant="soft"
              size="sm"
              disabled={replacing}
              onPress={() => void chooseFile()}
            />
          </Card>
        ) : picked ? (
          <Card style={styles.fileRow}>
            <View style={styles.fileIcon}>
              <Ionicons name="document-text-outline" size={17} color={colors.primaryGlow} />
            </View>
            <View style={{ flex: 1 }}>
              <AppText variant="smallMedium" numberOfLines={1}>
                {picked.name}
              </AppText>
              <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 10.5, marginTop: 4 }}>
                {(extOf(picked.name) || 'file').toUpperCase()}
                {picked.size ? ` · ${formatBytes(picked.size)}` : ''}
              </AppText>
            </View>
            <Button label={t('customDoc.changeFile')} variant="ghost" size="sm" onPress={() => void chooseFile()} />
          </Card>
        ) : (
          <Pressable
            testID="choose-template-file"
            accessibilityRole="button"
            onPress={() => void chooseFile()}
            disabled={uploadingMany}
            style={({ pressed }) => [styles.dropzone, pressed && { opacity: 0.82 }]}
          >
            {uploadingMany ? (
              <ActivityIndicator size="small" color={colors.primaryGlow} />
            ) : (
              <View style={styles.fileIcon}>
                <Ionicons name="cloud-upload-outline" size={17} color={colors.primaryGlow} />
              </View>
            )}
            <View style={{ flex: 1 }}>
              <AppText variant="smallMedium" style={{ fontSize: 13.5 }}>
                {uploadingMany ? t('customDoc.uploadingMany', { count: manyCount }) : t('customDoc.chooseFile')}
              </AppText>
              <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 11.5, marginTop: 1 }} numberOfLines={2}>
                {t('customDoc.chooseFileHint')}
              </AppText>
              <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 9.5, marginTop: 3 }}>
                {t('customDoc.fileHint')}
              </AppText>
            </View>
            <Ionicons name="add-circle-outline" size={18} color={colors.primaryGlow} />
          </Pressable>
        )}

        {editing && template ? (
          <Button
            label={t('customDoc.preview')}
            icon="eye-outline"
            variant="secondary"
            size="sm"
            onPress={() => router.push(`/document-preview?templateId=${template.id}`)}
            fullWidth
            style={{ marginTop: 8 }}
          />
        ) : null}

        {/* Metadata */}
        <AppText variant="eyebrow" color={colors.textSecondary} style={[styles.sectionLabel, { marginTop: 14 }]}>
          {t('customDoc.metadataSection').toUpperCase()}
        </AppText>
        <View style={{ gap: 10 }}>
          <Input
            testID="template-name-input"
            label={t('customDoc.nameLabel')}
            placeholder={t('customDoc.namePlaceholder')}
            value={name}
            onChangeText={(text) => {
              setName(text);
              if (formError) setFormError(null);
            }}
            maxLength={160}
          />
          <Input
            label={t('customDoc.categoryLabel')}
            placeholder={t('customDoc.categoryPlaceholder')}
            value={category}
            onChangeText={setCategory}
            maxLength={80}
          />
          <Input
            label={t('customDoc.descriptionLabel')}
            placeholder={t('customDoc.descriptionPlaceholder')}
            value={description}
            onChangeText={setDescription}
            multiline
            maxLength={2000}
            optionalLabel={t('common.optional')}
          />
        </View>

        {formError ? (
          <View style={styles.errorBanner}>
            <Ionicons name="alert-circle-outline" size={14} color={colors.danger} />
            <AppText variant="small" color={colors.danger} style={{ flex: 1 }}>
              {formError}
            </AppText>
          </View>
        ) : null}

        <Button
          testID="save-template-button"
          label={
            editing
              ? saving
                ? t('common.saving')
                : t('customDoc.saveMeta')
              : saving
                ? t('customDoc.creating')
                : t('customDoc.create')
          }
          icon={editing ? 'save-outline' : 'cloud-upload-outline'}
          loading={saving}
          disabled={saving || replacing || uploadingMany}
          onPress={() => void submit()}
          fullWidth
          style={{ marginTop: 12 }}
        />

        {editing ? (
          <Button
            testID="delete-template-button"
            label={t('common.delete')}
            icon="trash-outline"
            variant="danger"
            disabled={saving || replacing}
            onPress={() => setConfirmDelete(true)}
            fullWidth
            style={{ marginTop: 8 }}
          />
        ) : null}
      </ScrollView>

      </KeyboardAvoidingView>

      <ConfirmDialog
        visible={confirmDelete}
        title={t('customDoc.deleteTitle')}
        body={t('customDoc.deleteBody', { name: template?.name || '' })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleting}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void removeTemplate()}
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
  sectionLabel: {
    marginBottom: 6,
    marginLeft: 1,
    fontSize: 9,
  },
  fileRow: {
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
    borderColor: colors.primaryBorder,
    alignItems: 'center',
    justifyContent: 'center',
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
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    marginTop: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radii.sm,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
  },
  helperText: {
    fontFamily: fonts.medium,
  },
});
