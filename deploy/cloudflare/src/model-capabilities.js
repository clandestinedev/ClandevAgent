import { fail } from './common.js';

export const workerModel = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const visionModel = '@cf/meta/llama-3.2-11b-vision-instruct';
export const mistralVisionModel = '@cf/mistralai/mistral-small-3.1-24b-instruct';
export const conversationCharacters = 96000;
export const freeModel = 'deepseek/deepseek-v4.1-flash-1214-free';
export const visionLimits = Object.freeze({maxImages: 3, maxBytes: 4 * 1024 * 1024, maxOutput: 384,
  mimeTypes: ['image/jpeg', 'image/png'], perUserDaily: 6});

const isTokenRouter = model => model.provider === 'openai_compatible' &&
  model.model_id === freeModel && /^https:\/\/api\.tokenrouter\.com\/v1\/?$/.test(model.base_url);
const strategies = new Set(['text', 'json_object', 'native_tools']);
const visionModels = new Set([visionModel, mistralVisionModel]);

export function modelProfile(env, model) {
  const worker = model.is_system && !model.apiKey;
  const free = model.is_system && isTokenRouter(model);
  // Set only after exercising the configured account, endpoint and model. Generic BYOK flags
  // describe app features and cannot authorize provider-specific request parameters.
  const strategy = free ? (strategies.has(env.DEFAULT_AI_AGENT_MODE) ? env.DEFAULT_AI_AGENT_MODE : 'json_object') : 'text';
  const daily = Number(env.FREE_VISION_DAILY_IMAGES);
  const selectedVision = env.FREE_VISION_MODEL ?? visionModel;
  const auxiliary = !!(model.is_system && env.AI && env.WORKSPACES && visionModels.has(selectedVision) &&
    Number.isSafeInteger(daily) && daily > 0 && daily <= 1000);
  const native = !model.is_system && model.capabilities.includes('vision');
  return {
    text: true,
    streaming: model.capabilities.includes('streaming'),
    coding: model.capabilities.includes('code'),
    documentText: true,
    documents: { native: false, extraction: 'server_text', ocr: false, maxContextChars: 14000 },
    strategy,
    nativeTools: free,
    structuredJson: free,
    jsonSchema: false,
    contextTokens: null,
    disableThinkingForAgent: !!free,
    conversationCharacters,
    supportedParameters: worker ? ['messages','stream','max_tokens'] : model.provider === 'gemini'
      ? ['systemInstruction','contents'] : ['messages','model','stream',
        ...(model.provider === 'anthropic' ? ['system','max_tokens'] : free ? ['max_tokens','response_format','tools','tool_choice','thinking'] : [])],
    eligibility: model.is_system ? 'signed_in' : 'configuration_owner',
    maxOutputTokens: worker || model.provider === 'anthropic' || free ? 4096 : null,
    agentOutputTokens: free ? 8192 : null,
    requestFormat: worker ? 'workers_ai' : model.provider,
    cost: free ? 'zero_priced_model' : worker ? 'workers_ai_account_quota' : model.is_system ? 'operator_configured' : 'user_key',
    image: native ? { mode: 'native', maxImages: 6, maxBytes: 12 * 1024 * 1024,
      mimeTypes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] } :
      auxiliary ? { mode: 'auxiliary', provider: 'workers_ai', model: selectedVision,
        maxImages: visionLimits.maxImages, maxBytes: visionLimits.maxBytes, mimeTypes: visionLimits.mimeTypes } :
        { mode: 'unavailable' },
  };
}

export function checkImages(profile, images) {
  if (!images.length) return;
  const limits = profile.image;
  if (limits.mode === 'unavailable') fail(400, 'vision_not_supported');
  if (images.length > limits.maxImages) fail(400, 'vision_image_limit');
  if (images.some(image => !limits.mimeTypes.includes(image.mimeType))) fail(400, 'vision_media_type');
  if (images.reduce((size, image) => size + image.bytes, 0) > limits.maxBytes) fail(413, 'file_too_large');
}
