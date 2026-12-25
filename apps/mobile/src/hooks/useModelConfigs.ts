import { useCallback, useMemo, useRef, useState } from 'react';

import { aiApi } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { prefStore } from '@/lib/storage';
import { useI18n } from '@/i18n';
import type { AIConfig } from '@/types/api';

export function useModelConfigs() {
  const { t } = useI18n();
  const [configs, setConfigs] = useState<AIConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedRef = useRef<string | null>(null);

  const load = useCallback(
    async (preferredId?: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const list = await aiApi.list();
        setConfigs(list);
        const saved = await prefStore.get('last_model_id');
        const current = selectedRef.current;
        const candidate =
          (preferredId && list.some((c) => c.id === preferredId) && preferredId) ||
          (current && list.some((c) => c.id === current) && current) ||
          (saved && list.some((c) => c.id === saved) && saved) ||
          list[0]?.id ||
          null;
        selectedRef.current = candidate;
        setSelectedId(candidate);
        if (candidate) void prefStore.set('last_model_id', candidate);
      } catch (err) {
        setError(describeError(err, t));
      } finally {
        setLoading(false);
      }
    },
    [t],
  );

  const select = useCallback((id: string | null) => {
    selectedRef.current = id;
    setSelectedId(id);
    if (id) void prefStore.set('last_model_id', id);
  }, []);

  const selectedConfig = useMemo(
    () => configs.find((c) => c.id === selectedId) ?? null,
    [configs, selectedId],
  );

  return { configs, loading, error, selectedId, selectedConfig, load, select, setSelectedId: select };
}
