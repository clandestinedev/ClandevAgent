export type Locale = 'id' | 'en';

export type ProviderId = 'openai_compatible' | 'anthropic' | 'gemini';

export type CapabilityId =
  | 'streaming'
  | 'vision'
  | 'web_search'
  | 'image_generation'
  | 'code'
  | 'agent_tools';

export interface User {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  locale: Locale;
  nickname: string | null;
  ai_nickname: string | null;
  memory_enabled: boolean;
  created_at: string;
}

export interface AuthResponse {
  access_token: string;
  refresh_token: string;
  token_type: 'bearer';
  expires_in: number;
  user: User;
}

export interface EmailCodeRequestResponse {
  ok: boolean;
  expires_in: number;
  resend_after: number;
}

export interface ImageExecution {
  mode: 'native' | 'auxiliary' | 'unavailable';
  provider?: string;
  model?: string;
  maxImages?: number;
  maxBytes?: number;
  mimeTypes?: string[];
}

export interface AIConfig {
  id: string;
  name: string;
  provider: ProviderId;
  base_url: string;
  model_id: string;
  capabilities: CapabilityId[];
  has_api_key: boolean;
  is_system?: boolean;
  execution?: {
    image?: ImageExecution;
    documents?: { native: boolean; extraction: 'server_text'; ocr: boolean; maxContextChars: number };
    contextTokens?: number | null;
  };
  created_at: string;
  updated_at: string;
}

export interface AIConfigInput {
  name: string;
  provider: ProviderId;
  base_url: string;
  api_key?: string;
  model_id: string;
  capabilities: CapabilityId[];
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
  latency_ms: number | null;
}

export type StoredFileKind =
  | 'attachment'
  | 'template'
  | 'drop_source'
  | 'generated'
  | 'export'
  | 'project_zip';

export interface StoredFile {
  id: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  kind: StoredFileKind;
  created_at: string;
  content_url?: string;
  document?: {
    format: string;
    extracted_chars: number;
    chunk_count: number;
    page_count?: number;
    empty_pages?: number;
    sheet_count?: number;
    slide_count?: number;
    has_images?: boolean;
  } | null;
}

export interface AttachmentRef {
  file_id: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  kind: 'image' | 'document';
  content_url?: string;
}

export interface Source {
  title: string;
  url: string;
  snippet?: string;
}

export interface ActivityEvent {
  stage: ActivityStage;
  detail?: ActivityDetail | null;
}

export type ActivityStage =
  | 'thinking'
  | 'working'
  | 'writing'
  | 'generating'
  | 'generating_image'
  | 'analyzing_images'
  | 'planning'
  | 'reviewing'
  | 'reading_files'
  | 'analyzing_code'
  | 'creating_files'
  | 'editing_code'
  | 'searching'
  | 'installing_dependencies'
  | 'building'
  | 'testing'
  | 'debugging'
  | 'updating_preview'
  | 'reading'
  | 'processing';

export interface ActivityDetail {
  current?: number;
  total?: number;
  label?: string;
}

export interface Chat {
  id: string;
  title: string;
  model_config_id: string | null;
  created_at: string;
  updated_at: string;
  last_message?: string | null;
  message_count?: number;
}

export type MessageRole = 'user' | 'assistant';
export type MessageStatus = 'complete' | 'stopped' | 'error';

export interface Message {
  fallback_route?: { provider: string; model: string };
  vision_route?: { mode: 'native' | 'auxiliary'; provider: string; model: string };
  id: string;
  chat_id: string;
  role: MessageRole;
  content: string;
  status: MessageStatus;
  model_config_id: string | null;
  model_name?: string | null;
  attachments: AttachmentRef[];
  sources: Source[];
  images: StoredFile[];
  error_text?: string | null;
  created_at: string;
}

export interface ChatDetail extends Chat {
  messages: Message[];
}

export interface ChatSendOptions {
  web_search?: boolean;
  generate_image?: boolean;
}

export interface SendMessageInput {
  content: string;
  config_id: string;
  attachment_ids: string[];
  options: ChatSendOptions;
}

export interface Memory {
  id: string;
  content: string;
  created_at: string;
  updated_at: string;
}

export interface TemplateBlock {
  id: string;
  kind: 'heading' | 'paragraph' | 'placeholder' | 'list' | 'table_cell';
  style?: string | null;
  text: string;
  placeholder?: boolean;
}

export interface TemplateStructure {
  format: 'docx' | 'text' | 'pdf' | 'sheet';
  blocks: TemplateBlock[];
}

export interface DocumentTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  file: StoredFile;
  structure: TemplateStructure;
  extracted_text_preview: string;
  is_favorite: boolean;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface DropDocSection {
  id: string;
  block_ids: string[];
  label: string;
  content: string;
  needs_input: boolean;
  note: string;
  source_excerpt?: string | null;
}

export interface DropDocResult {
  sections: DropDocSection[];
  warnings: string[];
}

export type DropDocStatus =
  | 'queued'
  | 'reading'
  | 'mapping'
  | 'ready'
  | 'failed'
  | 'cancelled';

export interface DropDocJob {
  id: string;
  status: DropDocStatus;
  stage: string | null;
  progress: number;
  error: string | null;
  source_file: StoredFile;
  template_id: string | null;
  template_name: string;
  model_config_id: string;
  result: DropDocResult | null;
  coverage?: DocumentCoverage | null;
  references?: DocumentReference[];
  questions?: DocumentQuestion[];
  created_at: string;
  updated_at: string;
}

export type DocumentCoverage = { selected: number; total: number };
export type DocumentReference = { id: string; reference: string };
export type DocumentQuestion = {
  id: string;
  question: string;
  answer: string;
  references: DocumentReference[];
  coverage: DocumentCoverage;
};

export interface Starter {
  id:string;
  name:string;
  category:string;
  language:string;
  description:string;
  entry:string;
  build:string;
  icon:string;
  preview:boolean;
  execution:boolean;
  paths:string[];
}

export interface CodeProject {
  id: string;
  name: string;
  description: string;
  file_count: number;
  created_at: string;
  updated_at: string;
}

export interface ProjectFile {
  revision?: string;
  id: string;
  path: string;
  content: string;
  language: string;
  updated_at: string;
}

export type ChangeAction = 'create' | 'update' | 'delete';
export type ChangeStatus = 'pending' | 'applied' | 'rejected' | 'reverted';

export interface CodeChange {
  id: string;
  path: string;
  action: ChangeAction;
  previous_content: string | null;
  new_content: string | null;
  status: ChangeStatus;
}

export type ChangeSetStatus = 'proposed' | 'applied' | 'rejected' | 'undone';

export interface CodeChangeSet {
  id: string;
  project_id: string;
  prompt: string;
  explanation: string;
  status: ChangeSetStatus;
  model_config_id: string | null;
  changes: CodeChange[];
  created_at: string;
  applied_at?: string | null;
  undone_at?: string | null;
  requires_approval?: boolean;
  agent_run_id?: string | null;
}

// ---------------------------------------------------------------------------
// Code Agent Activity System
// ---------------------------------------------------------------------------

export type AgentRunMode = 'agent' | 'chat';
export type AgentRunStatus = 'queued' | 'running' | 'waiting_approval' | 'completed' | 'failed' | 'cancelled';
export type AgentStepStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface CodeAgentStep {
  id: string;
  title: string;
  activity: ActivityStage | string;
  status: AgentStepStatus;
  files: string[];
  summary: string;
  error?: string | null;
  requires_approval?: boolean;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface CodeAgentFileChange {
  path: string;
  action: 'create' | 'update' | 'delete';
  additions: number;
  deletions: number;
}

export interface CodeAgentLogEntry {
  model?: string;
  strategy?: string;
  stage?: string;
  parameters?: string[];
  provider_code?: string;
  output_tokens?: number;
  reasoning_tokens?: number;
  provider?: string;
  http_status?: number;
  duration_ms?: number;
  code?: string;
  ts: string;
  level: 'info' | 'success' | 'warning' | 'error';
  scope: string;
  message: string;
  files: string[];
}

export interface CodeAgentRun {
  correlation_id?: string;
  recoverable?: boolean;
  id: string;
  project_id: string;
  model_config_id: string | null;
  retry_of?: string | null;
  mode: AgentRunMode;
  prompt: string;
  status: AgentRunStatus;
  activity: ActivityStage | string | null;
  summary: string;
  steps: CodeAgentStep[];
  logs: CodeAgentLogEntry[];
  files: CodeAgentFileChange[];
  iterations: number;
  max_iterations: number;
  changeset_id: string | null;
  requires_approval: boolean;
  error: string | null;
  duration_ms: number | null;
  last_event_seq: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
}

export interface CodeAgentEvent {
  iterations?: number;
  mode?: AgentRunMode;
  run_id: string;
  task_id: string;
  seq: number;
  kind: 'status' | 'step' | 'delta' | 'log' | string;
  type: string;
  timestamp: string;
  status: AgentRunStatus | null;
  activity: ActivityStage | string | null;
  stage_status: AgentStepStatus | null;
  summary: string;
  files: string[];
  data: {
    step?: CodeAgentStep;
    log?: CodeAgentLogEntry;
    path?: string;
    action?: 'create' | 'update' | 'delete';
    delta?: string;
    changeset_id?: string;
    requires_approval?: boolean;
    error?: string;
    preview_updated?: boolean;
    rejected?: boolean;
    undone?: boolean;
    [key: string]: unknown;
  };
}

export interface RuntimeConfig {
  enabled: boolean;
  languages: string[];
  image: string | null;
}

export interface RuntimeResult {
  ok: boolean;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  timed_out: boolean;
  duration_ms: number;
}

export interface ApiErrorPayload {
  code?: string;
  message?: string;
  detail?: unknown;
}
