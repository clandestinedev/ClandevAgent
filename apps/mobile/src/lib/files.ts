import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImagePicker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

import type { StoredFile, StoredFileKind } from '@/types/api';

import { filesApi, resolveUrl } from './api';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB, mirrored by the backend.

export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif'];
export const DOCUMENT_EXTENSIONS = ['pdf', 'docx', 'txt', 'csv', 'xlsx'];
export const TEMPLATE_EXTENSIONS = ['pdf', 'docx', 'txt', 'csv', 'xlsx', 'md'];

export const DOCUMENT_MIME_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];

export const TEMPLATE_MIME_TYPES = [...DOCUMENT_MIME_TYPES, 'text/markdown'];

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  md: 'text/markdown',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

export interface PickedFile {
  uri: string;
  name: string;
  mimeType: string;
  size?: number;
  file?: File;
}

export function extOf(name: string): string {
  return name.split('.').pop()?.toLowerCase() || '';
}

export function mimeFromName(name: string, fallback = 'application/octet-stream'): string {
  return MIME_BY_EXT[extOf(name)] || fallback;
}

export function isAllowed(name: string, allowedExts: string[]): boolean {
  return allowedExts.includes(extOf(name));
}

export async function pickDocument(opts?: {
  template?: boolean;
  multiple?: boolean;
}): Promise<PickedFile[]> {
  const result = await DocumentPicker.getDocumentAsync({
    type: opts?.template ? TEMPLATE_MIME_TYPES : DOCUMENT_MIME_TYPES,
    multiple: opts?.multiple ?? false,
    copyToCacheDirectory: true,
  });
  if (result.canceled || !result.assets?.length) return [];
  return result.assets.map((asset) => ({
    uri: asset.uri,
    name: asset.name || `document-${Date.now()}`,
    mimeType: asset.mimeType || mimeFromName(asset.name || ''),
    size: asset.size,
    file: asset.file,
  }));
}

export async function pickImageFromLibrary(): Promise<PickedFile | null> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) throw new Error('permission_denied');
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: false,
    quality: 0.9,
  });
  if (result.canceled || !result.assets?.length) return null;
  const asset = result.assets[0];
  const name = asset.fileName || `image-${Date.now()}.jpg`;
  return {
    uri: asset.uri,
    name,
    mimeType: asset.mimeType || mimeFromName(name, 'image/jpeg'),
    size: asset.fileSize,
    file: (asset as unknown as { file?: File }).file,
  };
}

export async function takePhoto(): Promise<PickedFile | null> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) throw new Error('permission_denied');
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.9 });
  if (result.canceled || !result.assets?.length) return null;
  const asset = result.assets[0];
  const name = asset.fileName || `photo-${Date.now()}.jpg`;
  return {
    uri: asset.uri,
    name,
    mimeType: asset.mimeType || mimeFromName(name, 'image/jpeg'),
    size: asset.fileSize,
    file: (asset as unknown as { file?: File }).file,
  };
}

export async function uploadPickedFile(picked: PickedFile, kind: StoredFileKind): Promise<StoredFile> {
  const mimeType = picked.mimeType || mimeFromName(picked.name);
  const form = new FormData();
  if (Platform.OS === 'web') {
    let blob: Blob;
    if (picked.file) {
      blob = picked.file;
    } else {
      const res = await fetch(picked.uri);
      blob = await res.blob();
    }
    form.append('file', blob, picked.name);
  } else {
    form.append('file', {
      uri: picked.uri,
      name: picked.name,
      type: mimeType,
    } as unknown as Blob);
  }
  return filesApi.uploadForm(form, kind);
}

/** Download or share an exported file across web and native. */
export async function downloadOrShare(file: StoredFile): Promise<void> {
  const url = resolveUrl(file.content_url);
  if (!url) throw new Error('missing_url');
  if (Platform.OS === 'web') {
    // Fetch as a blob first: the API lives on another origin, where browsers ignore
    // the anchor `download` attribute and would just navigate to the file.
    const response = await fetch(url);
    if (!response.ok) throw new Error('download_failed');
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = file.original_name;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 6000);
    return;
  }
  const target = `${FileSystem.cacheDirectory || ''}${Date.now()}-${file.original_name.replace(/[^\w.\-]+/g, '_')}`;
  const result = await FileSystem.downloadAsync(url, target);
  if (result.status < 200 || result.status >= 300) throw new Error('download_failed');
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(result.uri, {
      mimeType: file.mime_type,
      dialogTitle: file.original_name,
    });
  }
}
