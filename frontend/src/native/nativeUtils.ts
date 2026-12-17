import { registerPlugin } from '@capacitor/core';
import { isNativeAndroid } from './timerNotification';

interface NativeUtilsPluginInterface {
  copyToClipboard(options: { text: string }): Promise<void>;
  shareText(options: { title?: string; text: string }): Promise<void>;
  shareFile(options: { filename: string; mimeType: string; content: string }): Promise<void>;
}

const NativeUtils = registerPlugin<NativeUtilsPluginInterface>('NativeUtils');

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
