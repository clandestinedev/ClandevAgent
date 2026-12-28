import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import {
  ApiError,
  authApi,
  getApiTokens,
  setApiTokens,
  setUnauthorizedHandler,
} from '@/lib/api';
import { prefStore, tokenStore } from '@/lib/storage';
import type { AuthResponse, Locale, User } from '@/types/api';

type AuthStatus = 'loading' | 'offline' | 'authenticated' | 'unauthenticated';

interface AuthContextValue {
  status: AuthStatus;
  user: User | null;
  locale: Locale;
  retrySession: () => void;
  signInWithEmailCode: (email: string, code: string) => Promise<void>;
  signInWithPassword: (email: string, password: string) => Promise<void>;
  signUpWithEmailCode: (email: string, code: string) => Promise<void>;
  logout: () => Promise<void>;
  setLocale: (locale: Locale) => Promise<void>;
  updateProfile: (
    patch: Partial<Pick<User, 'locale' | 'nickname' | 'ai_nickname' | 'memory_enabled' | 'name'>>,
  ) => Promise<User>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function detectDeviceLocale(): Locale {
  try {
    const tag =
      typeof Intl !== 'undefined' && Intl.DateTimeFormat
        ? Intl.DateTimeFormat().resolvedOptions().locale
        : 'id';
    return tag?.toLowerCase().startsWith('en') ? 'en' : 'id';
  } catch {
    return 'id';
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<User | null>(null);
  const [locale, setLocaleState] = useState<Locale>('id');
  const localeRef = useRef<Locale>('id');

  const applyLocale = useCallback((next: Locale) => {
    localeRef.current = next;
    setLocaleState(next);
    void prefStore.set('locale', next);
  }, []);

  const applyAuthResponse = useCallback(
    async (data: AuthResponse) => {
      const pair = { accessToken: data.access_token, refreshToken: data.refresh_token };
      setApiTokens(pair);
      await tokenStore.set(pair);
      setUser(data.user);
      applyLocale(data.user.locale);
      setStatus('authenticated');
    },
    [applyLocale],
  );

  const clearSession = useCallback(async () => {
    setApiTokens(null);
    await tokenStore.clear();
    setUser(null);
    setStatus('unauthenticated');
  }, []);

  const retrySession = useCallback(() => setStatus('loading'), []);

  useEffect(() => {
    if (status !== 'loading') return;
    let active = true;
    (async () => {
      const [savedLocale, tokens] = await Promise.all([prefStore.get('locale'), tokenStore.get()]);
      if (!active) return;
      if (savedLocale === 'en' || savedLocale === 'id') {
        localeRef.current = savedLocale;
        setLocaleState(savedLocale);
      } else {
        const detected = detectDeviceLocale();
        localeRef.current = detected;
        setLocaleState(detected);
      }
      if (!tokens) {
        setStatus('unauthenticated');
        return;
      }
      setApiTokens(tokens);
      try {
        const me = await authApi.me();
        if (!active) return;
        setUser(me);
        applyLocale(me.locale);
        setStatus('authenticated');
      } catch (error) {
        if (!active) return;
        if (error instanceof ApiError && error.status === 401) {
          // The refresh handler clears a rejected session.
          if (getApiTokens()) await clearSession();
        } else {
          setStatus('offline');
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [applyLocale, clearSession, status]);

  useEffect(() => {
    setUnauthorizedHandler(clearSession);
    return () => setUnauthorizedHandler(null);
  }, [clearSession]);

  const signInWithEmailCode = useCallback(
    async (email: string, code: string) => {
      const data = await authApi.verifyEmailCode(email, code);
      await applyAuthResponse(data);
    },
    [applyAuthResponse],
  );

  const signInWithPassword = useCallback(
    async (email: string, password: string) => {
      const data = await authApi.loginWithPassword(email, password);
      await applyAuthResponse(data);
    },
    [applyAuthResponse],
  );

  const signUpWithEmailCode = useCallback(
    async (email: string, code: string) => {
      const data = await authApi.verifyRegistrationCode(email, code);
      await applyAuthResponse(data);
    },
    [applyAuthResponse],
  );

  const logout = useCallback(async () => {
    const current = getApiTokens();
    try {
      await authApi.logout(current?.refreshToken ?? null);
    } catch {
      // Revoking locally is still required even if the server is unreachable.
    }
    await clearSession();
  }, [clearSession]);

  const setLocale = useCallback(
    async (next: Locale) => {
      const previous = localeRef.current;
      applyLocale(next);
      if (!user) return;
      try {
        const updated = await authApi.updateMe({ locale: next });
        setUser(updated);
      } catch (error) {
        applyLocale(previous);
        throw error;
      }
    },
    [applyLocale, user],
  );

  const updateProfile = useCallback<AuthContextValue['updateProfile']>(
    async (patch) => {
      const updated = await authApi.updateMe(patch);
      setUser(updated);
      if (patch.locale) applyLocale(updated.locale);
      return updated;
    },
    [applyLocale],
  );

  const refreshProfile = useCallback(async () => {
    const me = await authApi.me();
    setUser(me);
    applyLocale(me.locale);
  }, [applyLocale]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      locale,
      retrySession,
      signInWithEmailCode,
      signInWithPassword,
      signUpWithEmailCode,
      logout,
      setLocale,
      updateProfile,
      refreshProfile,
    }),
    [
      status,
      user,
      locale,
      retrySession,
      signInWithEmailCode,
      signInWithPassword,
      signUpWithEmailCode,
      logout,
      setLocale,
      updateProfile,
      refreshProfile,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
