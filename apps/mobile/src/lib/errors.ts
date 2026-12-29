import { ApiError } from './api';

type Translate = (key: string, vars?: Record<string, string | number>) => string;

const CODE_TO_KEY: Record<string, string> = {
  network: 'errors.network',
  api_unavailable: 'errors.apiUnavailable',
  rate_limited: 'errors.rateLimited',
  timeout: 'errors.timeout',
  unauthorized: 'errors.unauthorized',
  session_invalid: 'errors.unauthorized',
  forbidden: 'errors.forbidden',
  not_found: 'errors.notFound',
  validation: 'errors.validation',
  validation_error: 'errors.validation',
  file_too_large: 'errors.fileTooLarge',
  upload_body_limit: 'dropDoc.errors.bodyLimit',
  http_413: 'dropDoc.errors.bodyLimit',
  http_401: 'errors.unauthorized',
  http_403: 'errors.forbidden',
  invalid_multipart: 'dropDoc.errors.multipart',
  file_part_missing: 'dropDoc.errors.multipart',
  file_inaccessible: 'dropDoc.errors.inaccessible',
  file_name_too_long: 'dropDoc.errors.nameTooLong',
  permission_denied: 'dropDoc.errors.permission',
  invalid_mime_type: 'dropDoc.errors.mime',
  document_corrupt: 'dropDoc.errors.corrupt',
  document_encrypted: 'dropDoc.errors.encrypted',
  document_processing_limit: 'dropDoc.errors.processingLimit',
  document_parser_failed: 'dropDoc.errors.parser',
  ocr_unavailable: 'dropDoc.errors.ocr',
  document_question_limit: 'dropDoc.errors.questionLimit',
  generation_in_progress: 'dropDoc.errors.inProgress',
  unsupported_file_type: 'errors.unsupportedFile',
  storage_error: 'errors.storage',
  provider_error: 'errors.provider',
  provider_timeout: 'errors.timeout',
  provider_format: 'errors.provider',
  output_truncated: 'errors.providerTruncated',
  provider_empty_response: 'errors.providerEmpty',
  provider_invalid_json: 'errors.providerResponse',
  provider_invalid_envelope: 'errors.providerResponse',
  provider_unexpected_tools: 'errors.providerResponse',
  provider_response_limit: 'errors.providerContext',
  provider_unsupported_parameter: 'errors.providerCapability',
  provider_unsupported_tools: 'errors.providerCapability',
  provider_unsupported_structured: 'errors.providerCapability',
  provider_unsupported_image: 'chat.errorVision',
  provider_context_limit: 'errors.providerContext',
  provider_forbidden: 'errors.providerDenied',
  provider_unavailable: 'errors.providerUnreachable',
  agent_protocol_error: 'errors.agentPlan',
  agent_invalid_json: 'errors.agentPlan',
  agent_invalid_schema: 'errors.agentPlan',
  vision_timeout: 'errors.timeout',
  vision_provider_unavailable: 'chat.visionFailed',
  vision_license_required: 'chat.visionFailed',
  vision_incomplete: 'chat.visionFailed',
  vision_quota_exceeded: 'chat.visionQuota',
  vision_media_type: 'chat.errorVisionType',
  vision_image_limit: 'chat.errorVisionCount',
  vision_dimensions: 'errors.fileTooLarge',
  upload_conflict: 'errors.badRequest',
  stale_file: 'code.workspace.conflict',
  invalid_changeset_state: 'code.workspace.conflict',
  provider_auth_error: 'errors.providerAuth',
  provider_rate_limited: 'errors.providerRate',
  provider_unreachable: 'errors.providerUnreachable',
  provider_blocked_endpoint: 'errors.endpointBlocked',
  endpoint_blocked: 'errors.endpointBlocked',
  endpoint_private: 'customAi.endpointPrivate',
  invalid_email: 'login.invalidEmail',
  email_domain_not_allowed: 'errors.emailDomainNotAllowed',
  email_not_configured: 'errors.emailNotConfigured',
  email_delivery_failed: 'errors.emailDeliveryFailed',
  invalid_credentials: 'login.invalidCredentials',
  email_already_registered: 'login.emailAlreadyRegistered',
  weak_password: 'login.weakPassword',
  code_rate_limited: 'errors.codeRateLimited',
  code_invalid: 'errors.codeInvalid',
  code_expired: 'errors.codeExpired',
  code_too_many_attempts: 'errors.codeTooManyAttempts',
  vision_not_supported: 'chat.errorVision',
  web_search_not_supported: 'chat.errorWebSearchConfig',
  web_search_unavailable: 'chat.errorWebSearchConfig',
  image_generation_not_supported: 'chat.errorImageConfig',
  too_many_files: 'errors.tooManyFiles',
  export_failed: 'errors.exportFailed',
  no_model: 'errors.noModel',
  code_runtime_disabled: 'code.workspace.runtimeDisabled',
  runtime_disabled: 'code.workspace.runtimeDisabled',
  runtime_language_unsupported: 'code.workspace.runtimeLanguageUnsupported',
  runtime_unavailable: 'code.workspace.runtimeUnavailable',
  mapping_failed: 'errors.mappingFailed',
  web_search_failed: 'errors.webSearchFailed',
  template_in_use: 'errors.templateInUse',
  file_in_use: 'errors.fileInUse',
  attachment_not_found: 'errors.attachmentNotFound',
  empty_message: 'errors.emptyMessage',
  code_assist_failed: 'errors.codeAssistFailed',
  file_exists: 'code.workspace.fileExists',
  entry_not_found: 'code.workspace.runtimeUnavailable',
  image_prompt_required: 'errors.imagePromptRequired',
  conflicting_tools: 'chat.errorConflictingTools',
  empty_source_text: 'dropDoc.errorEmptySource',
  template_missing: 'dropDoc.errorTemplateMissing',
  source_file_missing: 'dropDoc.errorSourceMissing',
  job_not_ready: 'errors.jobNotReady',
  approval_required: 'code.agent.approvalRequiredTitle',
  invalid_base_url: 'customAi.validationBaseUrl',
  missing_api_key: 'customAi.validationApiKey',
  invalid_file: 'errors.invalidFile',
  empty_file: 'errors.emptyFile',
  invalid_path: 'errors.invalidPath',
  template_not_found: 'dropDoc.errorTemplateMissing',
  stream_disconnected: 'code.agent.connectionLost',
  server_restarted: 'code.agent.serverRestarted',
  job_not_cancellable: 'errors.badRequest',
  run_not_cancellable: 'errors.badRequest',
  run_not_retryable: 'errors.badRequest',
  ai_config_not_found: 'errors.noConfig',
  system_config_locked: 'customAi.systemLocked',
  chat_not_found: 'errors.notFound',
  project_not_found: 'errors.notFound',
  changeset_not_found: 'errors.notFound',
  agent_run_not_found: 'errors.notFound',
  dropdoc_not_found: 'errors.notFound',
  file_not_found: 'errors.notFound',
  message_not_found: 'errors.notFound',
  template_file_not_found: 'errors.notFound',
  cannot_regenerate: 'errors.badRequest',
  invalid_endpoint: 'errors.endpointBlocked',
  tests_failed: 'code.agent.stepFailed',
  build_failed: 'code.agent.stepFailed',
  repair_failed: 'code.agent.stepFailed',
  abort: '',
  aborted: '',
};

export function describeCode(code: string | null | undefined, t: Translate, fallbackKey = 'errors.generic'): string {
  if (!code) return t(fallbackKey);
  const key = CODE_TO_KEY[code];
  if (key) return t(key);
  return t(fallbackKey);
}

export function isAbortError(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.code === 'aborted' || error.code === 'abort') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

export function describeError(error: unknown, t: Translate, fallbackKey = 'errors.generic'): string {
  if (error instanceof ApiError) {
    if (error.code === 'aborted' || error.code === 'abort') return '';
    const key = CODE_TO_KEY[error.code];
    if (key) return t(key);
    if (error.code === 'http_422') return t('errors.validation');
    if (error.status === 0) return t('errors.network');
    if ([502, 503, 504].includes(error.status) || error.status >= 520) return t('errors.apiUnavailable');
    if (error.status >= 500) return t(fallbackKey);
    if (error.message && error.message !== error.code) return error.message;
    return t(fallbackKey);
  }
  if (error instanceof Error && error.message) return error.message;
  return t(fallbackKey);
}

export function isApiErrorCode(error: unknown, ...codes: string[]): boolean {
  return error instanceof ApiError && codes.includes(error.code);
}
