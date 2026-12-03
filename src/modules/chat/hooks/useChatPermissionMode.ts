import { useCallback, useSyncExternalStore } from 'react';

import { PROVIDER_PERMISSION_PREFERENCE_KEYS } from '@/shared/constants';
import type { LLMProvider, PermissionMode } from '@/shared/types';
import { hasCheckedUserPreferences, readUserPreference, subscribeToUserPreferences } from '@/shared/userSettings';

const MODE_CHANGED = 'chat:permission-mode-changed';

function subscribe(listener: () => void) {
  const unsubscribe = subscribeToUserPreferences(listener);
  window.addEventListener(MODE_CHANGED, listener);
  window.addEventListener('storage', listener);
  return () => {
    unsubscribe();
    window.removeEventListener(MODE_CHANGED, listener);
    window.removeEventListener('storage', listener);
  };
}

function readAccountMode(provider: LLMProvider): unknown {
  const settings = readUserPreference<{ permissionMode?: unknown; skipPermissions?: unknown }>(
    PROVIDER_PERMISSION_PREFERENCE_KEYS[provider], {},
  );
  if (provider === 'codex' || provider === 'antigravity') return settings.permissionMode;
  if ((provider === 'claude' || provider === 'cursor') && typeof settings.skipPermissions === 'boolean') {
    return settings.skipPermissions ? 'bypassPermissions' : 'default';
  }
  return null;
}

type ChatPermissionScope = {
  provider: LLMProvider;
  projectId?: string;
  sessionId?: string;
  modes: PermissionMode[];
  defaultMode: PermissionMode;
};

/** Keeps the chat composer's mode in sync with explicit choices and the account's agent settings. */
export function useChatPermissionMode({ provider, projectId, sessionId, modes, defaultMode }: ChatPermissionScope) {
  const lastKey = `permissionMode-last-${provider}`;
  // Each tab can be composing a different new conversation in the same project.
  const draftKey = `permissionMode-draft-${provider}-${projectId ?? ''}`;
  const sessionKey = sessionId ? `permissionMode-${sessionId}` : null;
  const resolvedMode = useSyncExternalStore(subscribe, () => {
    const override = sessionKey ? localStorage.getItem(sessionKey) : sessionStorage.getItem(draftKey);
    for (const candidate of [override, readAccountMode(provider)]) {
      const supported = modes.find(mode => mode === candidate);
      if (supported) return supported;
    }
    // A fresh browser has no account mirror. Its first message must not use a
    // provisional default while the account's actual permissions are loading.
    if (!hasCheckedUserPreferences()) return null;
    const lastMode = localStorage.getItem(lastKey);
    return modes.find(mode => mode === lastMode) ?? defaultMode;
  });
  const permissionMode = resolvedMode ?? defaultMode;

  const selectPermissionMode = useCallback((mode: PermissionMode) => {
    if (!modes.includes(mode)) return;
    if (sessionKey) localStorage.setItem(sessionKey, mode);
    else sessionStorage.setItem(draftKey, mode);
    // Existing installations without an account preference remember the last choice.
    localStorage.setItem(lastKey, mode);
    window.dispatchEvent(new Event(MODE_CHANGED));
  }, [draftKey, lastKey, modes, sessionKey]);

  const bindDraftPermissionMode = useCallback((newSessionId: string) => {
    const override = sessionStorage.getItem(draftKey);
    if (override === null) return;
    // Only an explicit draft choice becomes a session override. Inherited modes
    // must keep following Settings even after the first message.
    localStorage.setItem(`permissionMode-${newSessionId}`, override);
    sessionStorage.removeItem(draftKey);
    window.dispatchEvent(new Event(MODE_CHANGED));
  }, [draftKey]);

  const cyclePermissionMode = useCallback(() => {
    const nextIndex = (modes.indexOf(permissionMode) + 1) % modes.length;
    selectPermissionMode(modes[nextIndex]);
  }, [modes, permissionMode, selectPermissionMode]);

  return { permissionMode, permissionModeReady: resolvedMode !== null, selectPermissionMode, cyclePermissionMode, bindDraftPermissionMode };
}
