import { useSyncExternalStore } from 'react';

import { api, ApiRequestError, readApiJson } from '@/shared/api';
import { AUTH_SESSION_CLEARED_EVENT, AUTH_SESSION_EXPIRED_EVENT } from '@/shared/authToken';

type PushAttempt =
  | { status: 'pending'; message: string }
  | { status: 'success'; result: 'committed' | 'upToDate' | 'pushed' | 'synced' }
  | { status: 'error'; message: string; code: string; detail: string };

// Keep the latest attempt per account, project and Git destination for this tab's lifetime.
const attempts = new Map<string, PushAttempt>();
// Mounted explorer panels observe the same request, including after project navigation.
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function clearAttempts() {
  attempts.clear();
  notify();
}

window.addEventListener(AUTH_SESSION_CLEARED_EVENT, clearAttempts);
window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, clearAttempts);

/** ExplorerQuickPush uses this store to follow its selected destination across panel remounts. */
export function useExplorerPush(account: string | null, projectId: string, targetId: string) {
  const key = JSON.stringify([account, projectId, targetId]);
  const attempt = useSyncExternalStore(subscribe, () => attempts.get(key));

  async function submit(repository: string, message: string) {
    if (!targetId || attempts.get(key)?.status === 'pending') return;
    const pending = { status: 'pending', message } as const;
    attempts.set(key, pending);
    notify();

    let outcome: PushAttempt;
    try {
      const response = await api.git.quickPush(projectId, repository, targetId, message);
      const { committed, upToDate, synced } = await readApiJson<{ committed: boolean; upToDate: boolean; synced?: boolean }>(response);
      outcome = { status: 'success', result: synced ? 'synced' : committed ? 'committed' : upToDate ? 'upToDate' : 'pushed' };
    } catch (error) {
      outcome = {
        status: 'error',
        message,
        code: error instanceof ApiRequestError ? error.code ?? '' : '',
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    // A response from a signed-out account must not repopulate the cleared store.
    if (attempts.get(key) === pending) {
      attempts.set(key, outcome);
      notify();
    }
  }

  function dismiss() {
    if (attempts.get(key)?.status !== 'pending' && attempts.delete(key)) notify();
  }

  return { attempt, submit, dismiss };
}
