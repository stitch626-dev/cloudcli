import { render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { normalizedToChatMessages } from '@/modules/chat/hooks/useChatMessages';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { i18n } from '@/modules/i18n';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { NormalizedMessage } from '@/shared/types';

const previousLanguage = i18n.language;
afterEach(async () => { await i18n.changeLanguage(previousLanguage); });

const renderError = (code: string) => {
  const event: NormalizedMessage = {
    provider: 'antigravity', sessionId: 'existing', id: 'error-1', kind: 'error',
    timestamp: '2026-12-02T00:00:00Z', content: 'Upstream diagnostic message', context: { code },
  };
  const [message] = normalizedToChatMessages([event]);
  render(
    <UiPreferencesProvider>
      <MessageComponent message={message} provider={event.provider} prevMessage={null} createDiff={() => []} />
    </UiPreferencesProvider>,
  );
};

it.each([
  ['en', 'Settings → Agents → Antigravity → Account → Verify Google account'],
  ['zh-CN', '设置 → 智能体 → Antigravity → 账户 → 验证 Google 账号'],
])('shows the Google verification route in the %s transcript', async (locale, route) => {
  await i18n.changeLanguage(locale);
  renderError('ANTIGRAVITY_ACCOUNT_VERIFICATION_REQUIRED');
  expect(screen.getByText(route, { exact: false })).toBeTruthy();
  expect(screen.queryByText('Upstream diagnostic message')).toBeNull();
});

it('preserves the original diagnostic for other Antigravity errors', () => {
  renderError('UNKNOWN_PROVIDER_ERROR');
  expect(screen.getByText('Upstream diagnostic message')).toBeTruthy();
});
