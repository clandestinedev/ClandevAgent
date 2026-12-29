import { fail } from './common.js';

const maxFrame = 2_000_000;
const errorCodes = new Set(['bad_response_status_code', 'invalid_request_error', 'unsupported_parameter',
  'unsupported_value', 'invalid_api_key', 'insufficient_quota', 'rate_limit_exceeded', 'model_not_found',
  'overloaded_error', 'insufficient_user_quota', 'authentication_error', 'permission_error', 'context_length_exceeded']);

export function providerFailure(status, data, retryAfter = 0) {
  const error = data?.error ?? data?.errors?.[0] ?? data;
  const upstream = error?.code ?? error?.type;
  const reason = typeof error?.message === 'string' ? error.message.slice(0, 1500) : '';
  const parameter = typeof error?.param === 'string' ? error.param : '';
  const description = parameter + ' ' + reason;
  const unsupported = /unsupported|not supported|does not support|unknown parameter|unrecognized|unexpected field|not permitted|invalid parameter/i.test(description) ||
    upstream === 'unsupported_parameter' || upstream === 'unsupported_value';
  let code = 'provider_error';
  if (status === 401) code = 'provider_auth_error';
  else if (status === 403 || status === 402) code = 'provider_forbidden';
  else if (status === 429 || upstream === 'rate_limit_exceeded') code = 'provider_rate_limited';
  else if (status === 408 || status === 504) code = 'provider_timeout';
  else if (status >= 500) code = 'provider_unavailable';
  else if (upstream === 'context_length_exceeded' || /context length|context window.{0,24}exceed/i.test(reason)) code = 'provider_context_limit';
  else if (unsupported) {
    if (/response.format|json.schema|structured.output/i.test(description)) code = 'provider_unsupported_structured';
    else if (/tool.choice|\btools?\b|function.call/i.test(description)) code = 'provider_unsupported_tools';
    else if (/image|vision/i.test(description)) code = 'provider_unsupported_image';
    else code = 'provider_unsupported_parameter';
  }
  fail(502, code, {stage:'upstream', http_status:status, retry_after:retryAfter,
    provider_code:errorCodes.has(upstream) ? upstream : undefined,
    parameter:unsupported && /\bthinking\b/i.test(description) ? 'thinking' : undefined});
}

async function readBounded(response, max) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let size = 0;
  let content = '';
  let done = false;
  try {
    while (true) {
      const part = await reader.read();
      done = part.done;
      if (done) return content + decoder.decode();
      size += part.value.byteLength;
      if (size > max) fail(502, 'provider_response_limit', {stage:'decode'});
      content += decoder.decode(part.value, {stream:true});
    }
  } finally {
    if (!done) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readProviderError(response) {
  let data;
  try { data = JSON.parse(await readBounded(response, 16384)); } catch { /* status still classifies this response */ }
  const header = response.headers.get('retry-after');
  const retryAfter = !header ? 0 : /^\d+$/.test(header) ? Number(header) :
    Math.max(0, (Date.parse(header) - Date.now()) / 1000) || 0;
  providerFailure(response.status, data, retryAfter);
}

function decode(text, stage) {
  if (!text.trim()) fail(502, 'provider_empty_response', {stage});
  try { return JSON.parse(text); } catch { fail(502, 'provider_invalid_json', {stage}); }
}

function normalized(payload, acceptDocumentMapping = false) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    fail(502, 'provider_invalid_envelope', {stage:'normalize'});
  }
  if (payload.error || payload.type === 'error' || payload.success === false) providerFailure(200, payload);
  const data = payload.result && typeof payload.result === 'object' ? payload.result : payload;
  const choice = data.choices?.[0];
  const candidate = data.candidates?.[0];
  const stop = choice?.finish_reason ?? candidate?.finishReason ?? data.delta?.stop_reason ?? data.stop_reason;
  if (['length','MAX_TOKENS','max_tokens'].includes(stop)) {
    const usage = data.usage;
    const output = Number.isSafeInteger(usage?.completion_tokens) ? usage.completion_tokens : undefined;
    const reasoning = usage?.completion_tokens_details?.reasoning_tokens;
    fail(502, 'output_truncated', {stage:'normalize',output_tokens:output,
      reasoning_tokens:Number.isSafeInteger(reasoning) ? reasoning : undefined});
  }
  if (['content_filter','SAFETY','RECITATION','refusal'].includes(stop) || choice?.message?.refusal) {
    fail(502, 'provider_refused', {stage:'normalize'});
  }
  const mapping = acceptDocumentMapping && data.response && typeof data.response === 'object' &&
    Array.isArray(data.response.sections) ? JSON.stringify(data.response) : undefined;
  const responseValue = acceptDocumentMapping && typeof data.response === 'object' && !Array.isArray(data.response)
    ? mapping : data.response;
  const value = responseValue ?? choice?.delta?.content ?? choice?.message?.content ??
    choice?.text ?? data.delta?.text ?? (data.type === 'content_block_start' ? data.content_block?.text : undefined);
  const parts = candidate?.content?.parts ?? data.content ?? value;
  const text = typeof value === 'string' ? value : Array.isArray(parts) ? parts
    .filter(part => part && !part.thought && (!part.type || ['text','output_text'].includes(part.type)))
    .map(part => typeof part.text === 'string' ? part.text : '').join('') : '';
  const calls = choice?.message?.tool_calls ?? data.tool_calls;
  return {text, calls, reasoning:choice?.message?.reasoning_content, recognized: Object.hasOwn(data,'response') || typeof payload.result === 'string' ||
    Array.isArray(data.choices) || Array.isArray(data.candidates) || Array.isArray(data.content) ||
    Array.isArray(calls) || typeof data.type === 'string'};
}

async function readEvents(response, signal, emit) {
  let rest = '', frame = [];
  let finished = false;
  const decoder = new TextDecoder();
  const dispatch = async () => {
    const value = frame.join('\n');
    frame = [];
    if (!value.trim()) return;
    if (value.trim() === '[DONE]') { finished = true; return; }
    await emit(normalized(decode(value, 'sse')));
  };
  const line = async value => {
    if (!value) await dispatch();
    else if (value.startsWith('data:')) {
      // Some OpenAI gateways emit one JSON data line without a blank delimiter.
      if (frame.length && /^[\[{]/.test(frame[0].trim()) && /[}\]]$/.test(frame.at(-1).trim()) &&
          /^[\[{]/.test(value.slice(5).trim())) await dispatch();
      frame.push(value.slice(5).replace(/^ /, ''));
    }
  };
  let length = 0;
  for await (const bytes of response.body ?? []) {
    signal.throwIfAborted();
    length += bytes.byteLength;
    if (length > 4 * maxFrame) fail(502, 'provider_response_limit', {stage:'sse'});
    const lines = (rest + decoder.decode(bytes,{stream:true})).split(/\r?\n/);
    rest = lines.pop();
    if (rest.length > maxFrame) fail(502, 'provider_response_limit', {stage:'sse'});
    for (const item of lines) {
      await line(item);
      if (finished) return;
    }
  }
  await line((rest + decoder.decode()).replace(/\r$/, ''));
  if (!finished) await dispatch();
}

export async function readCompletion(response, onDelta, signal, acceptTools = false, acceptDocumentMapping = false) {
  let result = '';
  let calls, reasoning;
  let recognized = false;
  const emit = async value => {
    recognized ||= value.recognized;
    if (value.calls !== undefined) {
      if (calls || !Array.isArray(value.calls)) fail(502, 'provider_invalid_envelope', {stage:'tools'});
      if (value.calls.length) {
        calls = value.calls;
        if (typeof value.reasoning === 'string' && value.reasoning.length <= 24000) reasoning = value.reasoning;
      }
    }
    if (!value.text) return;
    if (result.length + value.text.length > 500000) fail(502,'provider_response_limit', {stage:'normalize'});
    result += value.text;
    await onDelta?.(value.text);
  };
  if (response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
    await readEvents(response, signal, emit);
  } else {
    const data = decode(await readBounded(response, maxFrame), 'json');
    if (typeof data?.result === 'string' && !data.error && data.success !== false) {
      await emit({text:data.result, recognized:true});
    } else await emit(normalized(data,acceptDocumentMapping));
  }
  if (acceptTools && calls?.length) return {text:result, toolCalls:calls, reasoning};
  if (calls?.length) fail(502, 'provider_unexpected_tools', {stage:'normalize'});
  if (!result.trim()) fail(502, recognized ? 'provider_empty_response' : 'provider_invalid_envelope', {stage:'normalize'});
  return acceptTools ? {text:result, toolCalls:[]} : result;
}
