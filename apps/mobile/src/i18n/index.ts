import { useMemo } from 'react';

import { useAuth } from '@/store/auth';
import type { Locale } from '@/types/api';

import { en } from './en';
import { id } from './id';

export const translations = { en, id } as const;

function lookup(tree: unknown, path: string): string | undefined {
  let node: unknown = tree;
  for (const part of path.split('.')) {
    if (node && typeof node === 'object' && part in (node as Record<string, unknown>)) {
      node = (node as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return typeof node === 'string' ? node : undefined;
}

export function translate(
  locale: Locale,
  key: string,
  vars?: Record<string, string | number>,
): string {
  const value = lookup(translations[locale] ?? en, key) ?? lookup(en, key) ?? key;
  if (!vars) return value;
  return value.replace(/\{(\w+)\}/g, (match, name: string) => {
    const v = vars[name];
    return v === undefined || v === null ? match : String(v);
  });
}

export function useI18n() {
  const { locale } = useAuth();
  return useMemo(
    () => ({
      locale,
      t: (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars),
    }),
    [locale],
  );
}
