import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

const ACCESS_KEY = 'clandevagent.access_token';
const REFRESH_KEY = 'clandevagent.refresh_token';

const isWeb = Platform.OS === 'web';

function webStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export const tokenStore = {
  async get(): Promise<TokenPair | null> {
    try {
      let access: string | null = null;
      let refresh: string | null = null;
      if (isWeb) {
        access = webStorage()?.getItem(ACCESS_KEY) ?? null;
        refresh = webStorage()?.getItem(REFRESH_KEY) ?? null;
      } else {
        access = await SecureStore.getItemAsync(ACCESS_KEY);
        refresh = await SecureStore.getItemAsync(REFRESH_KEY);
      }
      if (!access || !refresh) return null;
      return { accessToken: access, refreshToken: refresh };
    } catch {
      return null;
    }
  },

  async set(tokens: TokenPair): Promise<void> {
    if (isWeb) {
      webStorage()?.setItem(ACCESS_KEY, tokens.accessToken);
      webStorage()?.setItem(REFRESH_KEY, tokens.refreshToken);
      return;
    }
    await SecureStore.setItemAsync(ACCESS_KEY, tokens.accessToken, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
    await SecureStore.setItemAsync(REFRESH_KEY, tokens.refreshToken, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  },

  async clear(): Promise<void> {
    if (isWeb) {
      webStorage()?.removeItem(ACCESS_KEY);
      webStorage()?.removeItem(REFRESH_KEY);
      return;
    }
    await SecureStore.deleteItemAsync(ACCESS_KEY);
    await SecureStore.deleteItemAsync(REFRESH_KEY);
  },
};

export const prefStore = {
  async get(key: string): Promise<string | null> {
    try {
      return await AsyncStorage.getItem(`clandevagent.${key}`);
    } catch {
      return null;
    }
  },
  async set(key: string, value: string): Promise<void> {
    try {
      await AsyncStorage.setItem(`clandevagent.${key}`, value);
    } catch {
      // Preferences are best-effort.
    }
  },
  async remove(key: string): Promise<void> {
    try {
      await AsyncStorage.removeItem(`clandevagent.${key}`);
    } catch {
      // ignore
    }
  },
};
