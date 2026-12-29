import { fetch as expoFetch } from 'expo/fetch';
import { Platform } from 'react-native';

import type {
  AIConfig,
  AIConfigInput,
  ApiErrorPayload,
  AuthResponse,
  Chat,
  ChatDetail,
  ChatSendOptions,
  CodeAgentRun,
  CodeChangeSet,
  CodeProject,
  ConnectionTestResult,
  DocumentTemplate,
  DropDocJob,
  DocumentQuestion,
  DropDocResult,
  EmailCodeRequestResponse,
  Memory,
  Message,
  ProjectFile,
  RuntimeConfig,
  RuntimeResult,
  StoredFile,
  StoredFileKind,
  Starter,
  User,
} from '@/types/api';

import { tokenStore, type TokenPair } from './storage';

const DEV_URL =
  Platform.OS === 'android' ? 'http://10.0.2.2:8000/api/v1' : 'http://127.0.0.1:8000/api/v1';

// A local Expo .env must never redirect a release build to the developer's LAN.
export const API_URL = __DEV__
  ? (process.env.EXPO_PUBLIC_API_URL?.trim() || DEV_URL).replace(/\/+$/, '')
  : 'https://agent-api.clandev.id/api/v1';

const AUTH_TIMEOUT_MS = 25000;

export class ApiError extends Error {
  status: number;
  code: string;
  detail?: unknown;
  requestId?: string;

  constructor(status: number, code: string, message?: string, detail?: unknown) {
    super(message || code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

let tokens: TokenPair | null = null;
let unauthorizedHandler: (() => void) | null = null;
let refreshInFlight: Promise<boolean> | null = null;

export function setApiTokens(next: TokenPair | null): void {
  tokens = next;
}

export function getApiTokens(): TokenPair | null {
  return tokens;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function resolveUrl(path: string | undefined | null): string {
  if (!path) return '';
  if (/^https?:\/\//i.test(path)) return path;
  try {
    return new URL(path, new URL(API_URL).origin).toString();
  } catch {
    return path;
  }
}

async function parseError(response: Response): Promise<ApiError> {
  let payload: ApiErrorPayload | null = null;
  try {
    payload = (await response.json()) as ApiErrorPayload;
  } catch {
    // ignore non-JSON errors
  }
  let code = payload?.code || `http_${response.status}`;
  let message = payload?.message || '';
  if (Array.isArray(payload?.detail)) {
    const first = payload.detail[0] as { loc?: unknown[]; msg?: string } | undefined;
    code = code === `http_${response.status}` ? 'validation' : code;
    message = first?.msg || message;
  } else if (typeof payload?.detail === 'string' && !message) {
    message = payload.detail;
  }
  if (!message) {
    if (response.status === 401) message = 'unauthorized';
    else if (response.status === 404) message = 'not found';
    else message = `Request failed (${response.status})`;
  }
  const error = new ApiError(response.status, code, message, payload?.detail);
  error.requestId = response.headers.get('X-Request-Id') || undefined;
  return error;
}

async function refreshTokens(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  const current = tokens;
  if (!current?.refreshToken) return false;
  refreshInFlight = (async () => {
    try {
      const data = await request<AuthResponse>('/auth/refresh', {
        method: 'POST',
        auth: false,
        body: { refresh_token: current.refreshToken },
      });
      tokens = { accessToken: data.access_token, refreshToken: data.refresh_token };
      await tokenStore.set(tokens);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return false;
      throw error;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

function authHeaders(extra?: Record<string, string>, withAuth = true): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json', ...(extra || {}) };
  if (withAuth && tokens?.accessToken) headers.Authorization = `Bearer ${tokens.accessToken}`;
  return headers;
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  auth?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, auth = true, timeoutMs = path.startsWith('/auth/') ? AUTH_TIMEOUT_MS : 180000, signal } = options;
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);

  const run = async (): Promise<Response> => {
    const headers = authHeaders(isForm ? {} : { 'Content-Type': 'application/json' }, auth);
    return fetch(`${API_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
      signal: controller.signal,
    });
  };

  try {
    let response: Response;
    try {
      response = await run();
      if (response.status === 401 && auth) {
        const refreshed = await refreshTokens();
        if (refreshed) {
          response = await run();
        } else {
          unauthorizedHandler?.();
        }
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if ((error as Error)?.name === 'AbortError') {
        if (signal?.aborted) throw new ApiError(0, 'aborted', 'Request cancelled');
        throw new ApiError(0, 'timeout', 'Request timed out');
      }
      throw new ApiError(0, 'network', 'Network request failed');
    }
    if (!response.ok) throw await parseError(response);
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export interface SSEEvent {
  event: string;
  data: any;
}

interface StreamOptions {
  signal?: AbortSignal;
  onEvent: (event: SSEEvent) => void;
}

function parseSSEBlock(part: string): SSEEvent | null {
  if (!part.trim()) return null;
  let event = 'message';
  const dataLines: string[] = [];
  for (const line of part.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  if (!dataLines.length) return null;
  const raw = dataLines.join('\n');
  try {
    return { event, data: JSON.parse(raw) };
  } catch {
    return { event, data: raw };
  }
}

function parseSSEBuffer(buffer: string): { events: SSEEvent[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n\n');
  const rest = parts.pop() ?? '';
  const events = parts.map(parseSSEBlock).filter((e): e is SSEEvent => e !== null);
  return { events, rest };
}

/** POST and consume an SSE response using expo/fetch (streaming works on native and web). */
export async function streamRequest(path: string, body: unknown, options: StreamOptions): Promise<void> {
  const run = async (): Promise<Response> => {
    const headers = authHeaders({ 'Content-Type': 'application/json', Accept: 'text/event-stream' });
    return (await expoFetch(`${API_URL}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: options.signal,
    })) as unknown as Response;
  };

  let response: Response;
  try {
    response = await run();
    if (response.status === 401) {
      const refreshed = await refreshTokens();
      if (refreshed) {
        response = await run();
      } else {
        unauthorizedHandler?.();
      }
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if ((error as Error)?.name === 'AbortError') throw new ApiError(0, 'aborted', 'Generation stopped');
    throw new ApiError(0, 'network', 'Network request failed');
  }
  if (!response.ok) throw await parseError(response);
  await consumeSSE(response, options.onEvent);
}

async function consumeSSE(response: Response, onEvent: (evt: SSEEvent) => void): Promise<void> {
  if (!response.body) {
    const text = await response.text();
    const { events } = parseSSEBuffer(text + '\n\n');
    events.forEach(onEvent);
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { events, rest } = parseSSEBuffer(buffer);
      buffer = rest;
      for (const evt of events) onEvent(evt);
    }
    buffer += decoder.decode();
    const { events } = parseSSEBuffer(buffer + '\n\n');
    for (const evt of events) onEvent(evt);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

/** Consume an authenticated SSE endpoint via GET (used by Code Agent activity events). */
export async function streamGet(
  path: string,
  options: { signal?: AbortSignal; onEvent: (evt: SSEEvent) => void },
): Promise<void> {
  const run = async (): Promise<Response> => {
    const headers = authHeaders({ Accept: 'text/event-stream' });
    return (await expoFetch(`${API_URL}${path}`, { method: 'GET', headers, signal: options.signal })) as unknown as Response;
  };
  let response: Response;
  try {
    response = await run();
    if (response.status === 401) {
      const refreshed = await refreshTokens();
      if (refreshed) response = await run();
      else unauthorizedHandler?.();
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if ((error as Error)?.name === 'AbortError') throw new ApiError(0, 'aborted', 'Stream stopped');
    throw new ApiError(0, 'network', 'Network request failed');
  }
  if (!response.ok) throw await parseError(response);
  await consumeSSE(response, options.onEvent);
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export const authApi = {
  requestEmailCode: (email: string) =>
    request<EmailCodeRequestResponse>('/auth/email/request', {
      method: 'POST',
      body: { email },
      auth: false,
    }),
  verifyEmailCode: (email: string, code: string) =>
    request<AuthResponse>('/auth/email/verify', {
      method: 'POST',
      body: { email, code },
      auth: false,
    }),
  requestRegistrationCode: (email: string, password: string) =>
    request<EmailCodeRequestResponse>('/auth/register/request', {
      method: 'POST',
      body: { email, password },
      auth: false,
    }),
  verifyRegistrationCode: (email: string, code: string) =>
    request<AuthResponse>('/auth/register/verify', {
      method: 'POST',
      body: { email, code },
      auth: false,
    }),
  loginWithPassword: (email: string, password: string) =>
    request<AuthResponse>('/auth/login', {
      method: 'POST',
      body: { email, password },
      auth: false,
    }),
  me: () => request<User>('/auth/me'),
  logout: (refreshToken?: string | null) =>
    request<void>('/auth/logout', { method: 'POST', body: { refresh_token: refreshToken ?? null } }),
  updateMe: (patch: Partial<Pick<User, 'locale' | 'nickname' | 'ai_nickname' | 'memory_enabled' | 'name'>>) =>
    request<User>('/users/me', { method: 'PATCH', body: patch }),
};

// ---------------------------------------------------------------------------
// Custom AI
// ---------------------------------------------------------------------------

export const aiApi = {
  list: () => request<AIConfig[]>('/ai-configs'),
  get: (id: string) => request<AIConfig>(`/ai-configs/${id}`),
  create: (input: AIConfigInput) => request<AIConfig>('/ai-configs', { method: 'POST', body: input }),
  update: (id: string, input: Partial<AIConfigInput>) =>
    request<AIConfig>(`/ai-configs/${id}`, { method: 'PATCH', body: input }),
  remove: (id: string) => request<void>(`/ai-configs/${id}`, { method: 'DELETE' }),
  test: (input: Partial<AIConfigInput> & { id?: string }) =>
    request<ConnectionTestResult>('/ai-configs/test', { method: 'POST', body: input, timeoutMs: 45000 }),
};

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export type UploadOptions = {
  signal: AbortSignal;
  progress: (ratio:number) => void;
  uploadId?: string;
  uploaded?: () => void;
  retry?: boolean;
};

async function uploadWithProgress(form:FormData,kind:StoredFileKind,options:UploadOptions):Promise<StoredFile> {
  const send = () => new Promise<StoredFile>((resolve,reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    if (options.signal.aborted) return reject(new ApiError(0,'aborted'));
    const query = 'kind=' + encodeURIComponent(kind) +
      (options.uploadId ? '&upload_id=' + encodeURIComponent(options.uploadId) : '');
    xhr.open('POST',API_URL+'/files?' + query);
    for (const [name,value] of Object.entries(authHeaders())) xhr.setRequestHeader(name,value);
    xhr.timeout = 120000;
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total) options.progress(event.loaded/event.total);
    };
    xhr.upload.onload = () => options.uploaded?.();
    xhr.onabort = () => reject(new ApiError(0,'aborted'));
    xhr.onerror = () => reject(new ApiError(0,'network'));
    xhr.ontimeout = () => reject(new ApiError(0,'timeout'));
    xhr.onload = () => {
      let data: Partial<StoredFile> & { code?: string } = {};
      try {
        data = JSON.parse(xhr.responseText) || {};
      } catch { /* A proxy can return an HTML error body. */ }
      if (xhr.status>=200 && xhr.status<300 && typeof data.id==='string' && data.kind===kind) {
        resolve(data as StoredFile);
        return;
      }
      const error = new ApiError(xhr.status,data.code || (xhr.status>=400 ? `http_${xhr.status}` : 'upload_failed'));
      error.requestId = xhr.getResponseHeader('X-Request-Id') || undefined;
      reject(error);
    };
    xhr.onloadend = () => options.signal.removeEventListener('abort',abort);
    options.signal.addEventListener('abort',abort);
    try { xhr.send(form); }
    catch {
      options.signal.removeEventListener('abort',abort);
      reject(new ApiError(0,'file_inaccessible'));
    }
  });
  let refreshed = false;
  let retried = false;
  for (;;) {
    try { return await send(); }
    catch (error) {
      if (!(error instanceof ApiError) || options.signal.aborted) throw error;
      if (error.status===401 && !refreshed) {
        refreshed = true;
        if (await refreshTokens()) continue;
        unauthorizedHandler?.();
      }
      const transient = ['network','timeout'].includes(error.code) || [408,502,503,504].includes(error.status);
      if (options.retry && options.uploadId && !retried && transient) {
        retried = true;
        await new Promise(resolve => setTimeout(resolve, 600));
        options.progress(0);
        continue;
      }
      throw error;
    }
  }
}

export const filesApi = {
  uploadWithProgress,
  dropSourcePolicy: (signal: AbortSignal) => request<{ idempotent: boolean }>('/files/drop-source-policy', {
    signal, timeoutMs: 4500,
  }),
  get: (id: string) => request<StoredFile>(`/files/${id}`),
  remove: (id: string) => request<void>(`/files/${id}`, { method: 'DELETE' }),
  uploadForm: (form: FormData, kind: StoredFileKind) =>
    request<StoredFile>(`/files?kind=${encodeURIComponent(kind)}`, { method: 'POST', body: form, timeoutMs: 120000 }),
};

// ---------------------------------------------------------------------------
// Chats & generations
// ---------------------------------------------------------------------------

export interface GenerationCallbacks {
  signal?: AbortSignal;
  onEvent: (event: SSEEvent) => void;
}

export const chatApi = {
  list: () => request<Chat[]>('/chats'),
  create: (title?: string) => request<Chat>('/chats', { method: 'POST', body: { title: title ?? null } }),
  get: (id: string) => request<ChatDetail>(`/chats/${id}`),
  rename: (id: string, title: string) => request<Chat>(`/chats/${id}`, { method: 'PATCH', body: { title } }),
  remove: (id: string) => request<void>(`/chats/${id}`, { method: 'DELETE' }),
  send: (
    chatId: string,
    input: { content: string; config_id: string; attachment_ids: string[]; options: ChatSendOptions },
    callbacks: GenerationCallbacks,
  ) => streamRequest(`/chats/${chatId}/messages`, input, callbacks),
  regenerate: (
    chatId: string,
    input: { message_id: string; config_id: string; options: ChatSendOptions },
    callbacks: GenerationCallbacks,
  ) => streamRequest(`/chats/${chatId}/regenerate`, input, callbacks),
  stop: (generationId: string) => request<{ ok: boolean }>(`/generations/${generationId}/stop`, { method: 'POST' }),
};

// ---------------------------------------------------------------------------
// Memories
// ---------------------------------------------------------------------------

export const memoryApi = {
  list: () => request<Memory[]>('/memories'),
  create: (content: string) => request<Memory>('/memories', { method: 'POST', body: { content } }),
  update: (id: string, content: string) => request<Memory>(`/memories/${id}`, { method: 'PATCH', body: { content } }),
  remove: (id: string) => request<void>(`/memories/${id}`, { method: 'DELETE' }),
};

// ---------------------------------------------------------------------------
// Templates (Custom Doc)
// ---------------------------------------------------------------------------

export const templateApi = {
  list: () => request<DocumentTemplate[]>('/templates'),
  get: (id: string) => request<DocumentTemplate>(`/templates/${id}`),
  create: (form: FormData) =>
    request<DocumentTemplate>('/templates', { method: 'POST', body: form, timeoutMs: 120000 }),
  update: (
    id: string,
    patch: Partial<Pick<DocumentTemplate, 'name' | 'category' | 'description' | 'is_favorite' | 'is_default'>>,
  ) => request<DocumentTemplate>(`/templates/${id}`, { method: 'PATCH', body: patch }),
  replaceFile: (id: string, form: FormData) =>
    request<DocumentTemplate>(`/templates/${id}/file`, { method: 'PUT', body: form, timeoutMs: 120000 }),
  remove: (id: string) => request<void>(`/templates/${id}`, { method: 'DELETE' }),
};

// ---------------------------------------------------------------------------
// Drop Doc
// ---------------------------------------------------------------------------

export const dropDocApi = {
  createJob: (input: { source_file_id: string; template_id?: string; model_config_id: string }) =>
    request<DropDocJob>('/drop-doc/jobs', { method: 'POST', body: input }),
  listJobs: () => request<DropDocJob[]>('/drop-doc/jobs'),
  getJob: (id: string) => request<DropDocJob>(`/drop-doc/jobs/${id}`),
  saveResult: (id: string, result: DropDocResult) =>
    request<DropDocJob>(`/drop-doc/jobs/${id}/result`, { method: 'PATCH', body: result }),
  cancelJob: (id: string) => request<DropDocJob>(`/drop-doc/jobs/${id}/cancel`, { method: 'POST' }),
  exportJob: (id: string, format: 'docx' | 'pdf') =>
    request<StoredFile>(`/drop-doc/jobs/${id}/export`, { method: 'POST', body: { format }, timeoutMs: 120000 }),
  askQuestion: (id: string, question: string, signal: AbortSignal) =>
    request<DocumentQuestion>(`/drop-doc/jobs/${id}/questions`, { method: 'POST', body: { question }, signal }),
};

// ---------------------------------------------------------------------------
// Code workspace
// ---------------------------------------------------------------------------

export const codeApi = {
  listTemplates: () => request<Starter[]>('/code/templates'),
  listProjects: () => request<CodeProject[]>('/code/projects'),
  createProject: (input: { name: string; description?: string; template?: string; request_id?:string }) =>
    request<CodeProject>('/code/projects', { method: 'POST', body: input }),
  getProject: (id: string) => request<CodeProject>(`/code/projects/${id}`),
  deleteProject: (id: string) => request<void>(`/code/projects/${id}`, { method: 'DELETE' }),
  listFiles: (projectId: string) => request<ProjectFile[]>(`/code/projects/${projectId}/files`),
  createFile: (projectId: string, input: { path: string; content?: string }) =>
    request<ProjectFile>(`/code/projects/${projectId}/files`, { method: 'POST', body: input }),
  updateFile: (projectId: string, fileId: string, content: string, expected_revision?: string, path?: string) =>
    request<ProjectFile>(`/code/projects/${projectId}/files/${fileId}`, { method: 'PUT', body: { content, expected_revision, path } }),
  deleteFile: (projectId: string, fileId: string, revision: string) =>
    request<void>(`/code/projects/${projectId}/files/${fileId}?expected_revision=${encodeURIComponent(revision)}`, { method: 'DELETE' }),
  assist: (projectId: string, input: { prompt: string; model_config_id: string; active_path?: string | null }, signal?: AbortSignal) =>
    request<CodeChangeSet>(`/code/projects/${projectId}/assist`, { method: 'POST', body: input, timeoutMs: 240000, signal }),
  listChangeSets: (projectId: string) => request<CodeChangeSet[]>(`/code/projects/${projectId}/changesets`),
  applyChangeSet: (changeSetId: string, approveDestructive = false) =>
    request<CodeChangeSet>(`/code/changesets/${changeSetId}/apply`, {
      method: 'POST',
      body: { approve_destructive: approveDestructive },
    }),
  rejectChangeSet: (changeSetId: string) =>
    request<CodeChangeSet>(`/code/changesets/${changeSetId}/reject`, { method: 'POST' }),
  undoChangeSet: (changeSetId: string, change_id?: string) =>
    request<CodeChangeSet>(`/code/changesets/${changeSetId}/undo`, { method: 'POST', body: { change_id } }),
  createAgentRun: (projectId: string, input: { prompt: string; model_config_id: string; max_iterations?: number }) =>
    request<CodeAgentRun>(`/code/projects/${projectId}/agent/runs`, { method: 'POST', body: input, timeoutMs: 60000 }),
  listAgentRuns: (projectId: string) => request<CodeAgentRun[]>(`/code/projects/${projectId}/agent/runs`),
  getAgentRun: (runId: string) => request<CodeAgentRun>(`/code/agent/runs/${runId}`),
  cancelAgentRun: (runId: string) =>
    request<CodeAgentRun>(`/code/agent/runs/${runId}/cancel`, { method: 'POST', timeoutMs: 30000 }),
  retryAgentRun: (runId: string) =>
    request<CodeAgentRun>(`/code/agent/runs/${runId}/retry`, { method: 'POST', timeoutMs: 60000 }),
  streamAgentRun: (
    runId: string,
    options: { afterSeq?: number; signal?: AbortSignal; onEvent: (evt: SSEEvent) => void },
  ) => streamGet(`/code/agent/runs/${runId}/events?after_seq=${options.afterSeq ?? 0}`, options),
  exportProject: (projectId: string) =>
    request<StoredFile>(`/code/projects/${projectId}/export`, { method: 'POST', timeoutMs: 120000 }),
  runtimeConfig: () => request<RuntimeConfig>('/code/runtime'),
  runProject: (projectId: string, entryPath: string) =>
    request<RuntimeResult>(`/code/projects/${projectId}/run`, { method: 'POST', body: { entry_path: entryPath }, timeoutMs: 60000 }),
};

export async function fetchFileText(file: StoredFile): Promise<string> {
  const response = await fetch(resolveUrl(file.content_url));
  if (!response.ok) throw new ApiError(response.status, 'download_failed', 'Could not download file');
  return response.text();
}

export type { Message };
