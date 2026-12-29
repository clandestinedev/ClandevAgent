import { useEffect, useRef, useState } from 'react';

import { ApiError, filesApi, resolveUrl } from '@/lib/api';
import { pickDocument, prepareDropSource, releasePicked, uploadPickedFile, type PickedFile } from '@/lib/files';
import { useActivity } from '@/store/activity';
import type { StoredFile } from '@/types/api';

type Phase = 'selecting' | 'validating' | 'uploading' | 'extracting' | 'failed' | 'cancelled';
type Transfer = {
  phase: Phase;
  file?: PickedFile;
  ratio?: number;
  error?: ApiError;
  canRetry?: boolean;
};
type Pending = { file: PickedFile; id: string; retryEnabled?: boolean };

function release(file: PickedFile) {
  void releasePicked(file.uri).catch(() => undefined);
}

function retryable(error: ApiError) {
  return ['network', 'timeout'].includes(error.code) || [408, 502, 503, 504].includes(error.status);
}

export function useDropDocUpload() {
  const [source, setSource] = useState<StoredFile | null>(null);
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const mounted = useRef(true);
  const active = useRef<AbortController | null>(null);
  const pending = useRef<Pending | null>(null);
  const { startTask, finishTask } = useActivity();

  function releasePending() {
    if (pending.current) release(pending.current.file);
    pending.current = null;
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (active.current) active.current.abort();
      else releasePending();
    };
  }, []);

  function cancel() {
    active.current?.abort();
  }

  async function send(item: Pending, controller: AbortController) {
    const { signal } = controller;
    const taskId = 'dropdoc-upload-' + item.id;
    const { file } = item;
    startTask({ id: taskId, kind: 'upload', title: file.name, stage: 'working', stop: cancel, stoppable: true });
    setTransfer({ phase: 'uploading', file });
    try {
      if (item.retryEnabled === undefined) {
        const policy = await filesApi.dropSourcePolicy(signal).catch(() => null);
        item.retryEnabled = policy?.idempotent ?? false;
      }
      if (signal.aborted) throw new ApiError(0, 'aborted');
      const stored = await uploadPickedFile(file, 'drop_source', {
        signal,
        uploadId: item.id,
        retry: item.retryEnabled,
        progress: ratio => {
          if (!signal.aborted && mounted.current) setTransfer({
            phase: ratio >= 1 ? 'extracting' : 'uploading', file, ratio: Math.max(0, Math.min(ratio, 1)),
          });
        },
        uploaded: () => {
          if (!signal.aborted && mounted.current) setTransfer({ phase: 'extracting', file });
        },
      });
      if (signal.aborted || !mounted.current) {
        await filesApi.remove(stored.id).catch(() => undefined);
        throw new ApiError(0, 'aborted');
      }
      if (source && source.id !== stored.id) void filesApi.remove(source.id).catch(() => undefined);
      setSource({ ...stored, content_url: resolveUrl(stored.content_url) });
      setTransfer(null);
      finishTask(taskId, 'done');
      releasePending();
    } catch (caught) {
      if (signal.aborted) {
        finishTask(taskId, 'stopped');
        if (mounted.current) setTransfer({ phase: 'cancelled', file });
        releasePending();
      } else {
        const error = caught instanceof ApiError ? caught : new ApiError(0, 'file_inaccessible');
        const canRetry = retryable(error);
        finishTask(taskId, 'failed', error.code);
        if (mounted.current) setTransfer({ phase: 'failed', file, error, canRetry });
        if (!canRetry) releasePending();
      }
    } finally {
      active.current = null;
    }
  }

  async function pick() {
    if (active.current) return;
    releasePending();
    const controller = new AbortController();
    active.current = controller;
    setTransfer({ phase: 'selecting' });
    let picked: PickedFile | undefined;
    try {
      [picked] = await pickDocument({ dropSource: true });
      if (!picked || controller.signal.aborted) {
        if (picked) release(picked);
        if (mounted.current) setTransfer({ phase: 'cancelled' });
        active.current = null;
        return;
      }
      setTransfer({ phase: 'validating', file: picked });
      const file = await prepareDropSource(picked);
      if (file.uri !== picked.uri) release(picked);
      if (controller.signal.aborted) {
        release(file);
        if (mounted.current) setTransfer({ phase: 'cancelled' });
        active.current = null;
        return;
      }
      const id = [Date.now(), Math.random().toString(36).slice(2), 'doc'].join('-');
      const item = { file, id };
      pending.current = item;
      await send(item, controller);
    } catch (caught) {
      if (picked) release(picked);
      const code = /permission|security/i.test(String(caught)) ? 'permission_denied' : 'file_inaccessible';
      const error = caught instanceof ApiError ? caught : new ApiError(0, code);
      if (mounted.current) setTransfer({ phase: 'failed', file: picked, error });
      active.current = null;
    }
  }

  function retry() {
    if (active.current || !pending.current) return;
    const controller = new AbortController();
    active.current = controller;
    void send(pending.current, controller);
  }

  function dismiss() {
    if (active.current) return;
    releasePending();
    setTransfer(null);
  }

  async function removeSource() {
    if (!source) return;
    await filesApi.remove(source.id);
    setSource(null);
  }

  const busy = transfer !== null && transfer.phase !== 'failed' && transfer.phase !== 'cancelled';
  return { source, clearSource: () => setSource(null), removeSource, transfer, busy, pick, retry, cancel, dismiss };
}
