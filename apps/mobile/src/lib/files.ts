import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImagePicker from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

import type { StoredFile, StoredFileKind } from '@/types/api';

import { filesApi, resolveUrl, type UploadOptions } from './api';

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

export async function releasePicked(uri:string) {
  if (Platform.OS==='web' && uri.startsWith('blob:')) URL.revokeObjectURL(uri);
  if (Platform.OS!=='web' && FileSystem.cacheDirectory && uri.startsWith(FileSystem.cacheDirectory)) {
    await FileSystem.deleteAsync(uri,{idempotent:true});
  }
}

async function normalizeImage(asset:ImagePicker.ImagePickerAsset):Promise<PickedFile> {
  const {width,height,uri}=asset;
  const resize = Math.max(width,height)>2048 ? [{resize:width>=height ? {width:2048} : {height:2048}}] : [];
  const result = await manipulateAsync(uri,resize,{compress:0.87,format:SaveFormat.JPEG});
  if (uri!==result.uri) await releasePicked(uri);
  const info = Platform.OS==='web' ? null : await FileSystem.getInfoAsync(result.uri);
  const name=(asset.fileName || 'photo-'+Date.now()).replace(/\.[^.]+$/,'')+'.jpg';
  return {uri:result.uri,name,mimeType:'image/jpeg',size:info?.exists ? info.size : undefined};
}

export async function pickImageFromLibrary():Promise<PickedFile[]> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes:['images'],allowsMultipleSelection:true,selectionLimit:6,quality:1,
  });
  const picked:PickedFile[]=[];
  try {
    for (const asset of result.assets || []) picked.push(await normalizeImage(asset));
    return picked;
  } catch(error) {
    await Promise.all(picked.map(file=>releasePicked(file.uri)));
    throw error;
  }
}

export async function takePhoto(front=false):Promise<PickedFile | null> {
  const permission=await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) throw new Error(permission.canAskAgain?'permission_denied':'permission_blocked');
  const result=await ImagePicker.launchCameraAsync({
    mediaTypes:['images'],quality:1,cameraType:front ? ImagePicker.CameraType.front : ImagePicker.CameraType.back,
  });
  return result.assets?.[0] ? normalizeImage(result.assets[0]) : null;
}

export async function uploadPickedFile(picked: PickedFile, kind: StoredFileKind, options?:UploadOptions): Promise<StoredFile> {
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
  return options ? filesApi.uploadWithProgress(form,kind,options) : filesApi.uploadForm(form, kind);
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
  } else throw new Error('sharing_unavailable');
}

export async function shareSource(name: string, content: string) {
  if (Platform.OS === 'web') {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([content], { type:'text/plain;charset=utf-8' }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    return;
  }
  if (!FileSystem.cacheDirectory || !await Sharing.isAvailableAsync()) throw new Error('sharing_unavailable');
  const target = FileSystem.cacheDirectory + Date.now() + '-' + name.replace(/[^\w.-]/g,'_');
  try {
    await FileSystem.writeAsStringAsync(target,content);
    await Sharing.shareAsync(target,{mimeType:'text/plain',dialogTitle:name});
  } finally { await FileSystem.deleteAsync(target,{idempotent:true}); }
}
