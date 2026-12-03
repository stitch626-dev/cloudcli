import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';

import '@/modules/i18n';
import AntigravityPermissions from '@/modules/settings/tabs/agents-settings/sections/content/AntigravityPermissions';
import { readUserPreference, resetUserPreferences, writeUserPreference } from '@/shared/userSettings';

afterEach(resetUserPreferences);

test('the Antigravity account default is independent of the other providers', () => {
  writeUserPreference('claudePermissions', { skipPermissions: true });
  writeUserPreference('antigravityPermissions', { permissionMode: 'plan' });
  render(<AntigravityPermissions />);
  expect(screen.getByRole<HTMLInputElement>('radio', { name: /plan mode/i }).checked).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: /accept edits/i }));
  expect(readUserPreference('antigravityPermissions', null)).toEqual({ permissionMode: 'acceptEdits' });
  expect(readUserPreference('claudePermissions', null)).toEqual({ skipPermissions: true });
});
