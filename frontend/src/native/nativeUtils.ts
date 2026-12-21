import { registerPlugin } from '@capacitor/core';
import { isNativeAndroid } from './timerNotification';

interface NativeUtilsPluginInterface {
  copyToClipboard(options: { text: string }): Promise<void>;
  shareText(options: { title?: string; text: string }): Promise<void>;
  shareFile(options: { filename: string; mimeType: string; content: string }): Promise<void>;
  startAudioRecord(): Promise<void>;
  stopAudioRecord(): Promise<{ base64: string; mimeType: string }>;
  cancelAudioRecord(): Promise<void>;
}

const NativeUtils = registerPlugin<NativeUtilsPluginInterface>('NativeUtils');

export function canUseNativeAudioRecord(): boolean {
  return (
    isNativeAndroid() &&
    typeof NativeUtils?.startAudioRecord === 'function' &&
    typeof NativeUtils?.stopAudioRecord === 'function'
  );
}

export async function startAudioRecordNative(): Promise<void> {
  await NativeUtils.startAudioRecord();
}

export async function stopAudioRecordNative(): Promise<Blob> {
  const { base64, mimeType } = await NativeUtils.stopAudioRecord();
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'audio/mp4' });
}

export async function cancelAudioRecordNative(): Promise<void> {
  if (isNativeAndroid() && typeof NativeUtils?.cancelAudioRecord === 'function') {
    await NativeUtils.cancelAudioRecord();
  }
}

export async function copyTextNative(text: string): Promise<void> {
  if (isNativeAndroid() && typeof NativeUtils?.copyToClipboard === 'function') {
    await NativeUtils.copyToClipboard({ text });
    return;
  }
  await navigator.clipboard.writeText(text);
}

export async function shareTextNative(title: string, text: string): Promise<boolean> {
  if (isNativeAndroid() && typeof NativeUtils?.shareText === 'function') {
    await NativeUtils.shareText({ title, text });
    return true;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    await navigator.share({ title, text });
    return true;
  }
  return false;
}

export async function shareFileNative(
  filename: string,
  mimeType: string,
  content: string,
): Promise<boolean> {
  if (isNativeAndroid() && typeof NativeUtils?.shareFile === 'function') {
    await NativeUtils.shareFile({ filename, mimeType, content });
    return true;
  }
  return false;
}
