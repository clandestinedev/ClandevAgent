import type { AIConfig, AttachmentRef, ImageExecution } from '@/types/api';

export function imageRoute(config: AIConfig | null): ImageExecution {
  return config?.execution?.image ??
    (config?.capabilities.includes('vision') ? { mode: 'native' as const } : { mode: 'unavailable' as const });
}

export function attachmentIssue(config: AIConfig | null, pending: AttachmentRef[], imageGeneration: boolean) {
  if (pending.length && imageGeneration) return 'attachments.generation';
  const images = pending.filter(file => file.kind === 'image');
  if (!images.length || !config) return null;
  const route = imageRoute(config);
  if (route.mode === 'unavailable') return 'chat.errorVision';
  if (route.maxImages !== undefined && images.length > route.maxImages) return 'chat.errorVisionCount';
  if (route.maxBytes !== undefined && images.reduce((size, file) => size + file.size_bytes, 0) > route.maxBytes) {
    return 'errors.fileTooLarge';
  }
  if (route.mimeTypes && images.some(file => !route.mimeTypes?.includes(file.mime_type))) return 'chat.errorVisionType';
  return null;
}

const generatedName = /^(?:image-)?(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[a-f0-9]{24,}|(?:photo|image)[_-]\d{10,})$/i;

export function meaningfulImageName(name: string | null | undefined) {
  const basename = name?.split(/[/\\]/).at(-1)?.trim();
  if (!basename || generatedName.test(basename.replace(/\.[^.]+$/, ''))) return null;
  return basename;
}
