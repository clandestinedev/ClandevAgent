import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Button, IconButton } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { PageHeader } from '@/components/ui/PageHeader';
import { Screen } from '@/components/ui/Screen';
import { Skeleton } from '@/components/ui/Shimmer';
import { ProviderGlyph } from '@/components/ui/ProviderBadge';
import { useI18n } from '@/i18n';
import { aiApi } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { useToast } from '@/store/toast';
import { colors, fonts, radii } from '@/theme';
import type { AIConfig, CapabilityId, ProviderId } from '@/types/api';

const PROVIDERS: { id: ProviderId; titleKey: string; descKey: string; placeholderKey: string; defaultUrl: string }[] = [
  {
    id: 'openai_compatible',
    titleKey: 'customAi.providerOpenAI',
    descKey: 'customAi.providerOpenAIDesc',
    placeholderKey: 'customAi.baseUrlPlaceholderOpenAI',
    defaultUrl: 'https://api.openai.com/v1',
  },
  {
    id: 'anthropic',
    titleKey: 'customAi.providerAnthropic',
    descKey: 'customAi.providerAnthropicDesc',
    placeholderKey: 'customAi.baseUrlPlaceholderAnthropic',
    defaultUrl: 'https://api.anthropic.com/v1',
  },
  {
    id: 'gemini',
    titleKey: 'customAi.providerGemini',
    descKey: 'customAi.providerGeminiDesc',
    placeholderKey: 'customAi.baseUrlPlaceholderGemini',
    defaultUrl: 'https://generativelanguage.googleapis.com/v1beta',
  },
];

const CAPABILITIES: {
  id: CapabilityId;
  icon: keyof typeof Ionicons.glyphMap;
  titleKey: string;
  descKey: string;
}[] = [
  { id: 'streaming', icon: 'flash-outline', titleKey: 'customAi.capStreaming', descKey: 'customAi.capStreamingDesc' },
  { id: 'vision', icon: 'eye-outline', titleKey: 'customAi.capVision', descKey: 'customAi.capVisionDesc' },
  { id: 'web_search', icon: 'globe-outline', titleKey: 'customAi.capWebSearch', descKey: 'customAi.capWebSearchDesc' },
  { id: 'image_generation', icon: 'image-outline', titleKey: 'customAi.capImage', descKey: 'customAi.capImageDesc' },
  { id: 'code', icon: 'code-slash-outline', titleKey: 'customAi.capCode', descKey: 'customAi.capCodeDesc' },
  { id: 'agent_tools', icon: 'git-network-outline', titleKey: 'customAi.capAgentTools', descKey: 'customAi.capAgentToolsDesc' },
];

interface FieldErrors {
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  modelId?: string;
  capabilities?: string;
}

export default function CustomAIEditScreen() {
  const params = useLocalSearchParams<{ id?: string }>();
  const id = params.id ? String(params.id) : null;
  const editing = !!id;
  const router = useRouter();
  const { t } = useI18n();
  const { showToast } = useToast();

  const [loading, setLoading] = useState(editing);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [config, setConfig] = useState<AIConfig | null>(null);

  const [name, setName] = useState('');
  const [provider, setProvider] = useState<ProviderId>('openai_compatible');
  const [baseUrl, setBaseUrl] = useState(PROVIDERS[0].defaultUrl);
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [modelId, setModelId] = useState('');
  const [capabilities, setCapabilities] = useState<CapabilityId[]>(['streaming', 'code']);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const testingRef = useRef(false);
  const savingRef = useRef(false);
  const deletingRef = useRef(false);

  const loadConfig = async () => {
    if (!id) return;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await aiApi.get(id);
      setConfig(data);
      setName(data.name);
      setProvider(data.provider);
      setBaseUrl(data.base_url);
      setModelId(data.model_id);
      setCapabilities(data.capabilities as CapabilityId[]);
      setApiKey('');
    } catch (err) {
      setLoadError(describeError(err, t));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (id) void loadConfig();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const providerMeta = PROVIDERS.find((p) => p.id === provider) || PROVIDERS[0];

  const clearTest = () => {
    if (testResult) setTestResult(null);
    if (formError) setFormError(null);
  };

  const chooseProvider = (next: ProviderId) => {
    const prevDefault = providerMeta.defaultUrl;
    setProvider(next);
    const nextMeta = PROVIDERS.find((p) => p.id === next);
    if (nextMeta && (!baseUrl.trim() || baseUrl.trim() === prevDefault)) {
      setBaseUrl(nextMeta.defaultUrl);
    }
    if (next === 'anthropic') {
      setCapabilities((prev) => prev.filter((c) => c !== 'image_generation'));
    }
    setErrors((prev) => ({ ...prev, baseUrl: undefined }));
    clearTest();
  };

  const toggleCapability = (cap: CapabilityId) => {
    if (cap === 'image_generation' && provider === 'anthropic') return;
    setCapabilities((prev) => {
      if (prev.includes(cap)) return prev.filter((c) => c !== cap);
      // Agent tools run on top of the Code capability, so enabling it turns Code on too.
      if (cap === 'agent_tools') return Array.from(new Set([...prev, 'code', 'agent_tools'])) as CapabilityId[];
      return [...prev, cap];
    });
    setErrors((prev) => ({ ...prev, capabilities: undefined }));
    clearTest();
  };

  const validate = (forTest = false): boolean => {
    const next: FieldErrors = {};
    if (!name.trim()) next.name = t('customAi.validationName');
    const url = baseUrl.trim();
    let urlOk = false;
    try {
      const parsed = new URL(url);
      const allowLocal =
        process.env.EXPO_PUBLIC_ALLOW_LOCAL_AI_ENDPOINTS === 'true' &&
        parsed.protocol === 'http:' &&
        ['127.0.0.1', 'localhost'].includes(parsed.hostname);
      urlOk = (parsed.protocol === 'https:' || allowLocal) && !!parsed.hostname && !parsed.username && !parsed.password;
    } catch {
      urlOk = false;
    }
    if (!urlOk) next.baseUrl = t('customAi.validationBaseUrl');
    if (!editing && !apiKey.trim()) next.apiKey = t('customAi.validationApiKey');
    if (forTest && !apiKey.trim() && !editing) next.apiKey = t('customAi.validationApiKey');
    if (!modelId.trim()) next.modelId = t('customAi.validationModel');
    if (capabilities.length === 0) next.capabilities = t('customAi.validationCapabilities');
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleTest = async () => {
    if (testingRef.current) return;
    if (!validate(true)) {
      setTestResult({ ok: false, message: t('customAi.testRequiresFields') });
      return;
    }
    testingRef.current = true;
    setTesting(true);
    setTestResult(null);
    try {
      const result = await aiApi.test({
        id: editing && !apiKey.trim() ? id || undefined : undefined,
        name: name.trim(),
        provider,
        base_url: baseUrl.trim(),
        api_key: apiKey.trim() || undefined,
        model_id: modelId.trim(),
        capabilities,
      });
      setTestResult({
        ok: true,
        message: t('customAi.testSuccess', { latency: Math.round(result.latency_ms ?? 0) }),
      });
    } catch (err) {
      setTestResult({ ok: false, message: describeError(err, t, 'customAi.testFailed') });
    } finally {
      testingRef.current = false;
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (savingRef.current) return;
    if (!validate(false)) {
      setFormError(t('customAi.validationFailed'));
      return;
    }
    savingRef.current = true;
    setFormError(null);
    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        provider,
        base_url: baseUrl.trim(),
        model_id: modelId.trim(),
        capabilities,
      };
      if (editing && id) {
        await aiApi.update(id, { ...payload, ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}) });
        showToast(t('customAi.updated'), 'success');
      } else {
        await aiApi.create({ ...payload, api_key: apiKey.trim() });
        showToast(t('customAi.created'), 'success');
      }
      if (router.canGoBack()) router.back();
      else router.replace('/settings/custom-ai');
    } catch (err) {
      setFormError(describeError(err, t));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!id || deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    try {
      await aiApi.remove(id);
      showToast(t('customAi.deleted'), 'success');
      setConfirmDelete(false);
      if (router.canGoBack()) router.back();
      else router.replace('/settings/custom-ai');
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
      onBack={() => (router.canGoBack() ? router.back() : router.replace('/settings/custom-ai'))}
      eyebrow={t('customAi.eyebrow')}
      title={editing ? t('customAi.editTitle') : t('customAi.newTitle')}
    />
  );

  if (editing && loading) {
    return (
      <Screen topInset testID="custom-ai-edit-screen">
        {header}
        <View style={{ paddingHorizontal: 16, gap: 8, paddingTop: 8 }}>
          <Skeleton width="100%" height={46} radius={12} />
          <Skeleton width="100%" height={42} radius={12} />
          <Skeleton width="100%" height={130} radius={14} />
          <Skeleton width="100%" height={42} radius={12} />
          <Skeleton width="100%" height={42} radius={12} />
        </View>
      </Screen>
    );
  }

  if (editing && loadError) {
    return (
      <Screen topInset testID="custom-ai-edit-screen">
        {header}
        <EmptyState
          icon="cloud-offline-outline"
          title={t('common.error')}
          body={loadError}
          action={<Button label={t('common.retry')} onPress={() => void loadConfig()} fullWidth />}
        />
      </Screen>
    );
  }

  if (editing && config?.is_system) {
    const providerTitle = PROVIDERS.find((p) => p.id === config.provider);
    return (
      <Screen topInset testID="custom-ai-edit-screen">
        {header}
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.scroll}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.infoBox}>
            <Ionicons name="lock-closed-outline" size={14} color={colors.primaryGlow} />
            <AppText variant="small" color={colors.textSecondary} style={{ flex: 1, fontSize: 12 }} testID="system-config-notice">
              {t('customAi.systemLocked')}
            </AppText>
          </View>
          <Card style={{ marginTop: 10, gap: 7 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <ProviderGlyph provider={config.provider} size={28} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText variant="bodyMedium" numberOfLines={1} style={{ fontSize: 14 }}>
                  {config.name}
                </AppText>
                <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 11.5 }}>
                  {providerTitle ? t(providerTitle.titleKey) : config.provider}
                </AppText>
              </View>
            </View>
            <AppText variant="mono" color={colors.textSecondary} style={{ fontSize: 11 }}>
              {config.model_id}
            </AppText>
            <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 11.5 }}>
              {config.base_url}
            </AppText>
          </Card>
          <Button
            testID="system-config-back-button"
            label={t('common.back')}
            variant="secondary"
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/settings/custom-ai'))}
            fullWidth
            style={{ marginTop: 12 }}
          />
        </ScrollView>
      </Screen>
    );
  }

  return (
    <Screen topInset testID="custom-ai-edit-screen">
      {header}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.infoBox}>
            <Ionicons name="lock-closed-outline" size={14} color={colors.primaryGlow} />
            <AppText variant="small" color={colors.textSecondary} style={{ flex: 1, fontSize: 11.5 }}>
              {t('customAi.formSubtitle')}
            </AppText>
          </View>

          <View style={{ gap: 11 }}>
            <Input
              testID="ai-name-input"
              label={t('customAi.nameLabel')}
              placeholder={t('customAi.namePlaceholder')}
              value={name}
              onChangeText={(text) => {
                setName(text);
                setErrors((prev) => ({ ...prev, name: undefined }));
                clearTest();
              }}
              error={errors.name}
              leftIcon="pricetag-outline"
              maxLength={100}
            />

            <View>
              <AppText variant="smallMedium" style={{ marginBottom: 5 }}>
                {t('customAi.providerLabel')}
              </AppText>
              <View style={{ gap: 6 }}>
                {PROVIDERS.map((item) => {
                  const active = provider === item.id;
                  return (
                    <Pressable
                      key={item.id}
                      testID={`provider-${item.id}`}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active }}
                      onPress={() => chooseProvider(item.id)}
                      style={({ pressed }) => [styles.providerRow, active && styles.providerRowActive, pressed && { opacity: 0.84 }]}
                    >
                      <ProviderGlyph provider={item.id} size={28} />
                      <View style={{ flex: 1 }}>
                        <AppText variant="smallMedium" style={{ fontSize: 13 }}>
                          {t(item.titleKey)}
                        </AppText>
                        <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 11.5, marginTop: 0 }} numberOfLines={1}>
                          {t(item.descKey)}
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

            <Input
              testID="ai-base-url-input"
              label={t('customAi.baseUrlLabel')}
              placeholder={t(providerMeta.placeholderKey)}
              value={baseUrl}
              onChangeText={(text) => {
                setBaseUrl(text);
                setErrors((prev) => ({ ...prev, baseUrl: undefined }));
                clearTest();
              }}
              hint={t('customAi.baseUrlHint')}
              error={errors.baseUrl}
              leftIcon="link-outline"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />

            <View>
              <Input
                testID="ai-api-key-input"
                label={t('customAi.apiKeyLabel')}
                placeholder={editing ? t('customAi.apiKeyPlaceholderEdit') : t('customAi.apiKeyPlaceholderNew')}
                value={apiKey}
                onChangeText={(text) => {
                  setApiKey(text);
                  setErrors((prev) => ({ ...prev, apiKey: undefined }));
                  clearTest();
                }}
                error={errors.apiKey}
                secureTextEntry={!showKey}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                leftIcon="key-outline"
                rightElement={
                  <IconButton
                    icon={showKey ? 'eye-off-outline' : 'eye-outline'}
                    size={30}
                    variant="ghost"
                    color={colors.textSecondary}
                    accessibilityLabel={showKey ? t('customAi.keyHidden') : t('customAi.apiKeyLabel')}
                    onPress={() => setShowKey((v) => !v)}
                  />
                }
              />
              {editing && config?.has_api_key && !apiKey ? (
                <View style={styles.storedKeyRow}>
                  <Ionicons name="shield-checkmark-outline" size={14} color={colors.success} />
                  <AppText variant="small" color={colors.success} style={{ flex: 1, fontSize: 12 }}>
                    {t('customAi.apiKeyStored')}
                  </AppText>
                </View>
              ) : (
                <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 6, fontSize: 12 }}>
                  {t('customAi.apiKeyHint')}
                </AppText>
              )}
            </View>

            <Input
              testID="ai-model-id-input"
              label={t('customAi.modelIdLabel')}
              placeholder={t('customAi.modelIdPlaceholder')}
              value={modelId}
              onChangeText={(text) => {
                setModelId(text);
                setErrors((prev) => ({ ...prev, modelId: undefined }));
                clearTest();
              }}
              hint={t('customAi.modelIdHint')}
              error={errors.modelId}
              leftIcon="cube-outline"
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={200}
            />

            <View>
              <AppText variant="smallMedium">{t('customAi.capabilitiesLabel')}</AppText>
              <AppText variant="small" color={colors.textSecondary} style={{ marginTop: 2, marginBottom: 6, fontSize: 11.5 }}>
                {t('customAi.capabilitiesHint')}
              </AppText>
              <View style={{ gap: 6 }}>
                {CAPABILITIES.map((cap) => {
                  const active = capabilities.includes(cap.id);
                  const disabled = cap.id === 'image_generation' && provider === 'anthropic';
                  return (
                    <Pressable
                      key={cap.id}
                      testID={`capability-${cap.id}`}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: active, disabled }}
                      disabled={disabled}
                      onPress={() => toggleCapability(cap.id)}
                      style={({ pressed }) => [
                        styles.capRow,
                        active && styles.capRowActive,
                        disabled && { opacity: 0.4 },
                        pressed && { opacity: 0.78 },
                      ]}
                    >
                      <View style={[styles.capIcon, active && { backgroundColor: colors.primarySoft, borderColor: colors.primaryBorder }]}>
                        <Ionicons name={cap.icon} size={15} color={active ? colors.primaryGlow : colors.textSecondary} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <AppText variant="smallMedium" style={{ fontSize: 13 }}>
                          {t(cap.titleKey)}
                        </AppText>
                        <AppText variant="small" color={colors.textSecondary} style={{ fontSize: 11.5, marginTop: 0 }} numberOfLines={2}>
                          {t(cap.descKey)}
                        </AppText>
                      </View>
                      <View style={[styles.checkbox, active && styles.checkboxActive]}>
                        {active ? <Ionicons name="checkmark" size={12} color={colors.primaryGlow} /> : null}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
              {errors.capabilities ? (
                <AppText variant="small" color={colors.danger} style={{ marginTop: 6 }}>
                  {errors.capabilities}
                </AppText>
              ) : null}
            </View>
          </View>

          {testResult ? (
            <View style={[styles.resultBox, { borderColor: testResult.ok ? 'rgba(110,231,183,0.32)' : 'rgba(248,113,113,0.32)', backgroundColor: testResult.ok ? colors.successSoft : colors.dangerSoft }]}>
              <Ionicons
                name={testResult.ok ? 'checkmark-circle-outline' : 'alert-circle-outline'}
                size={17}
                color={testResult.ok ? colors.success : colors.danger}
              />
              <AppText variant="small" color={testResult.ok ? colors.success : colors.danger} style={{ flex: 1 }}>
                {testResult.message}
              </AppText>
            </View>
          ) : null}

          {formError ? (
            <View style={styles.errorBox} testID="ai-form-error">
              <Ionicons name="alert-circle-outline" size={16} color={colors.danger} />
              <AppText variant="small" color={colors.danger} style={{ flex: 1 }}>
                {formError}
              </AppText>
            </View>
          ) : null}

          <Button
            testID="test-ai-connection-button"
            label={testing ? t('customAi.testing') : t('customAi.testConnection')}
            icon="pulse-outline"
            variant="secondary"
            loading={testing}
            disabled={testing || saving}
            onPress={() => void handleTest()}
            fullWidth
            style={{ marginTop: 12 }}
          />
          <Button
            testID="save-ai-config-button"
            label={saving ? t('customAi.saving') : t('customAi.save')}
            icon="save-outline"
            loading={saving}
            disabled={saving || testing}
            onPress={() => void handleSave()}
            fullWidth
            style={{ marginTop: 8 }}
          />
          {editing ? (
            <Button
              testID="delete-ai-config-button"
              label={t('customAi.delete')}
              icon="trash-outline"
              variant="danger"
              disabled={saving || testing}
              onPress={() => setConfirmDelete(true)}
              fullWidth
              style={{ marginTop: 8 }}
            />
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>

      <ConfirmDialog
        visible={confirmDelete}
        title={t('customAi.deleteTitle')}
        body={t('customAi.deleteBody', { name: config?.name || name })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleting}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void handleDelete()}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: {
    paddingHorizontal: 16,
    paddingTop: 2,
    paddingBottom: 24,
  },
  infoBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    padding: 9,
    borderRadius: radii.md,
    backgroundColor: colors.primarySofter,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    marginBottom: 11,
  },
  providerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 7,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  providerRowActive: {
    borderColor: colors.primaryBorder,
    backgroundColor: colors.primarySofter,
  },
  storedKeyRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    marginTop: 6,
  },
  capRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 7,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  capRowActive: {
    borderColor: colors.primaryBorder,
    backgroundColor: colors.primarySofter,
  },
  capIcon: {
    width: 28,
    height: 28,
    borderRadius: radii.sm,
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.borderSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkbox: {
    width: 19,
    height: 19,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.elevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxActive: {
    backgroundColor: colors.primarySoft,
    borderColor: colors.primaryBorder,
  },
  resultBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    marginTop: 12,
    padding: 9,
    borderRadius: radii.sm,
    borderWidth: 1,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    marginTop: 9,
    padding: 9,
    borderRadius: radii.sm,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
  },
  mono: {
    fontFamily: fonts.mono,
  },
});
