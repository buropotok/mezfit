import { registerPlugin } from '@capacitor/core';
import { isNativeAndroid } from './capacitor';

type AndroidUpdateBridge = {
  check(): Promise<{ versionCode?: number }>;
  install(): Promise<{ status: 'current' | 'permission-required' | 'installer-opened' }>;
};

const androidUpdate = registerPlugin<AndroidUpdateBridge>('MezfitUpdate');

export async function checkAndroidUpdate(): Promise<number | null> {
  if (!isNativeAndroid()) return null;
  const { versionCode } = await androidUpdate.check();
  return typeof versionCode === 'number' && Number.isSafeInteger(versionCode) && versionCode > 0
    ? versionCode
    : null;
}

export async function installAndroidUpdate(): ReturnType<AndroidUpdateBridge['install']> {
  return androidUpdate.install();
}
