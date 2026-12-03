import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import { useChatProviderState } from '@/modules/chat/hooks/useChatProviderState';
import type { LLMProvider, PermissionMode, Project, ProjectSession } from '@/shared/types';
import { resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

/**
 * The composer resolves the tool-permission settings it sends with every
 * `chat.send` from a per-provider preference key. That lookup used to be a
 * nested ternary whose last branch was Claude's key, so a provider without its
 * own arm silently inherited Claude's `allowedTools` and, worse, Claude's
 * `skipPermissions`.
 *
 * These tests drive the real hook: they seed the preference store, submit a
 * message and read the options handed to `sendMessage`, so pointing the
 * composer's lookup back at `'claudePermissions'` fails them.
 */

const PROJECT: Project = {
  projectId: 'project-1',
  displayName: 'Project One',
  fullPath: '/tmp/project-one',
};

const SESSION: ProjectSession = { id: 'session-1' };

type SentMessage = {
  type: string;
  options?: {
    permissionMode?: PermissionMode;
    toolsSettings?: { allowedTools?: string[]; skipPermissions?: boolean };
    skipPermissions?: boolean;
  };
};

/** Sends one message through the real submit path and returns its `chat.send` options. */
const submit = async (provider: LLMProvider, override?: PermissionMode) => {
  const sent: SentMessage[] = [];
  const selectedSession = { ...SESSION, __provider: provider };
  const view = renderHook(() => {
    const providerState = useChatProviderState({ selectedSession, selectedProject: PROJECT });
    const composer = useChatComposerState({
      selectedProject: PROJECT,
      selectedSession,
      currentSessionId: SESSION.id,
      ...providerState,
      currentProviderModel: 'test-model',
      currentProviderEffort: 'medium',
      isLoading: false,
      canAbortSession: false,
      tokenBudget: null,
      sendMessage: (message) => {
        sent.push(message as SentMessage);
      },
      scrollToBottom: () => undefined,
      addMessage: () => undefined,
      setIsUserScrolledUp: () => undefined,
      setPendingPermissionRequests: () => undefined,
    });
    return { ...composer, providerState };
  });

  await act(async () => {
    if (override) view.result.current.providerState.selectPermissionMode(override);
    view.result.current.setInput('hello');
  });
  await act(async () => {
    await view.result.current.handleSubmit({ preventDefault: () => undefined } as never);
  });

  const send = sent.find((message) => message.type === 'chat.send');
  assert.ok(send, 'expected the composer to dispatch a chat.send');
  assert.equal(send.options?.permissionMode, view.result.current.providerState.permissionMode);
  view.unmount();
  return send.options ?? {};
};

const seedAllProviderSettings = () => {
  writeUserPreference('claudePermissions', {
    allowedTools: ['claude-tool'],
    skipPermissions: true,
  });
  writeUserPreference('cursorPermissions', {
    allowedTools: ['cursor-tool'],
    skipPermissions: false,
  });
  writeUserPreference('codexPermissions', {
    allowedTools: ['codex-tool'],
    skipPermissions: false,
  });
  writeUserPreference('opencodePermissions', {
    allowedTools: ['opencode-tool'],
    skipPermissions: false,
  });
};

beforeEach(() => {
  // The composer's slash-command hook fetches commands and skills on mount.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => new Response(String(url).endsWith('/antigravity/models')
      ? JSON.stringify({ success: true, data: { models: { DEFAULT: 'test-model', OPTIONS: [{ value: 'test-model', label: 'Gemini' }] } } })
      : '[]', {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })),
  );
  // The preference store keeps its copy in memory, so clearing localStorage is
  // not enough to give each case a store with nothing in it.
  resetUserPreferences();
  localStorage.clear();
});

afterEach(() => {
  // Also drops the debounced save the seeding queued, so no preference write
  // outlives the stubbed fetch.
  resetUserPreferences();
  vi.unstubAllGlobals();
  localStorage.clear();
});

test.each<[LLMProvider, string]>([
  ['claude', 'claude-tool'],
  ['cursor', 'cursor-tool'],
  ['codex', 'codex-tool'],
  ['opencode', 'opencode-tool'],
])('a %s send carries the tools stored under that provider own preference', async (provider, tool) => {
  seedAllProviderSettings();

  const options = await submit(provider);

  assert.deepEqual(options.toolsSettings?.allowedTools, [tool]);
});

test('skipPermissions follows the sending provider, not Claude', async () => {
  seedAllProviderSettings();

  const claudeOptions = await submit('claude');
  assert.equal(claudeOptions.skipPermissions, true);

  const opencodeOptions = await submit('opencode');
  assert.equal(opencodeOptions.skipPermissions, false);
});

test('a provider with nothing stored sends empty tool settings, not Claude settings', async () => {
  writeUserPreference('claudePermissions', {
    allowedTools: ['claude-tool'],
    disallowedTools: ['nope'],
    skipPermissions: true,
  });

  const options = await submit('cursor');

  assert.deepEqual(options.toolsSettings, {
    allowedTools: [],
    disallowedTools: [],
    skipPermissions: false,
  });
  assert.equal(options.skipPermissions, false);
});

test('Codex sends the account default on a fresh browser and over a stale last-used mode', async () => {
  writeUserPreference('codexPermissions', { permissionMode: 'bypassPermissions' });
  assert.equal((await submit('codex')).permissionMode, 'bypassPermissions');

  localStorage.setItem('permissionMode-last-codex', 'default');
  assert.equal((await submit('codex')).permissionMode, 'bypassPermissions');
});

test('Codex honors an explicit session default even when the account uses unrestricted mode', async () => {
  writeUserPreference('codexPermissions', { permissionMode: 'bypassPermissions' });
  assert.equal((await submit('codex', 'default')).permissionMode, 'default');
  assert.equal((await submit('codex')).permissionMode, 'default');
});

test('Claude sends the displayed mode and preserves tool rules when a session overrides skipping', async () => {
  seedAllProviderSettings();
  assert.equal((await submit('claude')).permissionMode, 'bypassPermissions');
  const options = await submit('claude', 'acceptEdits');
  assert.equal(options.permissionMode, 'acceptEdits');
  assert.deepEqual(options.toolsSettings?.allowedTools, ['claude-tool']);
  assert.equal(options.toolsSettings?.skipPermissions, false);
  assert.equal(options.skipPermissions, false);
});

test.each<PermissionMode>(['default', 'acceptEdits', 'plan', 'bypassPermissions'])(
  'Antigravity sends the explicit %s mode even when the stored skip flag disagrees',
  async (mode) => {
    writeUserPreference('antigravityPermissions', {
      permissionMode: 'acceptEdits',
      skipPermissions: mode !== 'bypassPermissions',
    });
    const result = await submit('antigravity', mode);
    assert.equal(result.permissionMode, mode);
    assert.equal(result.skipPermissions, mode === 'bypassPermissions');
    assert.equal(result.toolsSettings?.skipPermissions, mode === 'bypassPermissions');
  },
);
