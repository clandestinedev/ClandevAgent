import type { AttachmentRef, ChatSendOptions } from '@/types/api';

export interface PendingSend {
  chatId: string;
  content: string;
  configId: string;
  attachments: AttachmentRef[];
  options: ChatSendOptions;
}

let pending: PendingSend | null = null;

export function setPendingSend(value: PendingSend): void {
  pending = value;
}

export function takePendingSend(chatId: string): PendingSend | null {
  if (pending && pending.chatId === chatId) {
    const value = pending;
    pending = null;
    return value;
  }
  return null;
}

export function clearPendingSend(): void {
  pending = null;
}
