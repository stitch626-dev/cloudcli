import { useSyncExternalStore } from 'react';

import { readSelectedProvider } from '@/shared/selectedProvider';
import { subscribeToUserPreferences } from '@/shared/userSettings';
import type { LLMProvider } from '@/shared/types';

/** Chat, git and quick settings follow the selected provider through account hydration and same-tab edits. */
export function useSelectedProvider(): LLMProvider {
  return useSyncExternalStore(subscribeToUserPreferences, readSelectedProvider);
}
