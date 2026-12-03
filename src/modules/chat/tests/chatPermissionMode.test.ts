import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useChatProviderState } from '@/modules/chat/hooks/useChatProviderState';
import { api } from '@/shared/api';
import type { ProjectSession } from '@/shared/types';
import { hydrateUserPreferences, resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

function openChat(session: ProjectSession | null = null) {
  return renderHook(({ selectedSession, projectId }) => useChatProviderState({
    selectedSession,
    selectedProject: { projectId, displayName: projectId, fullPath: '/work/' + projectId },
  }), { initialProps: { selectedSession: session, projectId: 'one' } });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetUserPreferences();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true })));
  vi.spyOn(api.user, 'preferences').mockResolvedValue(Response.json({ preferences: {} }));
});

afterEach(() => {
  resetUserPreferences();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('a cold composer waits for the account and follows its selected provider and permission updates', async () => {
  localStorage.setItem('permissionMode-last-codex', 'default');
  vi.mocked(api.user.preferences).mockResolvedValue(Response.json({ preferences: {
    selectedProvider: 'codex', codexPermissions: { permissionMode: 'bypassPermissions' },
  } }));
  const { result } = openChat();
  expect(result.current.permissionModeReady).toBe(false);
  await act(hydrateUserPreferences);
  expect(result.current.provider).toBe('codex');
  expect(result.current.permissionModeReady).toBe(true);
  expect(result.current.permissionMode).toBe('bypassPermissions');

  act(() => writeUserPreference('codexPermissions', { permissionMode: 'acceptEdits' }));
  expect(result.current.permissionMode).toBe('acceptEdits');
});

test.each(['codex', 'antigravity'] as const)('a %s draft override survives reload and belongs only to the session created from that draft', async (provider) => {
  writeUserPreference('selectedProvider', provider);
  writeUserPreference(`${provider}Permissions`, { permissionMode: 'bypassPermissions' });
  const draft = openChat();
  await act(async () => draft.result.current.selectPermissionMode('default'));
  draft.unmount();
  const { result, rerender } = openChat();
  expect(result.current.permissionMode).toBe('default');
  rerender({ projectId: 'two', selectedSession: null });
  expect(result.current.permissionMode).toBe('bypassPermissions');
  rerender({ projectId: 'one', selectedSession: { id: 'another', provider } });
  expect(result.current.permissionMode).toBe('bypassPermissions');
  rerender({ projectId: 'one', selectedSession: null });
  act(() => result.current.bindDraftPermissionMode('created'));
  rerender({ projectId: 'one', selectedSession: { id: 'created', provider } });
  expect(result.current.permissionMode).toBe('default');
  rerender({ projectId: 'one', selectedSession: null });
  expect(result.current.permissionMode).toBe('bypassPermissions');
});

test('a session that inherited the account mode continues to follow Settings after its first send', async () => {
  writeUserPreference('selectedProvider', 'codex');
  writeUserPreference('codexPermissions', { permissionMode: 'bypassPermissions' });
  const { result, rerender } = openChat();
  await act(async () => result.current.bindDraftPermissionMode('created'));
  rerender({ projectId: 'one', selectedSession: { id: 'created', provider: 'codex' } });
  act(() => writeUserPreference('codexPermissions', { permissionMode: 'default' }));
  expect(result.current.permissionMode).toBe('default');
  expect(localStorage.getItem('permissionMode-created')).toBeNull();
});

test('an older installation uses its last supported choice when the account has no preset', async () => {
  localStorage.setItem('permissionMode-existing', 'plan');
  localStorage.setItem('permissionMode-last-codex', 'acceptEdits');
  const { result } = openChat({ id: 'existing', provider: 'codex' });
  await act(hydrateUserPreferences);
  expect(result.current.provider).toBe('codex');
  expect(result.current.permissionMode).toBe('acceptEdits');
  act(() => writeUserPreference('codexPermissions', { permissionMode: 'default' }));
  expect(result.current.permissionMode).toBe('default');
});
