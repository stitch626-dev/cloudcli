import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { ANTIGRAVITY_PERMISSION_MODES } from '@/shared/constants';
import { readUserPreference, subscribeToUserPreferences, writeUserPreference } from '@/shared/userSettings';

function readMode() {
  const settings = readUserPreference<{ permissionMode?: string }>('antigravityPermissions', {});
  return ANTIGRAVITY_PERMISSION_MODES.find(mode => mode === settings.permissionMode) ?? 'default';
}

/** Lets settings change the account default used by Antigravity drafts and sessions without an override. */
export default function AntigravityPermissions() {
  const { t } = useTranslation(['settings', 'chat']);
  // The account default can arrive after opening settings or be edited in another component.
  const selected = useSyncExternalStore(subscribeToUserPreferences, readMode);
  return (
    <fieldset className="space-y-3">
      <legend className="text-lg font-medium">{t('permissions.antigravity.accountDefault')}</legend>
      {ANTIGRAVITY_PERMISSION_MODES.map(mode => (
        <label key={mode} className="flex cursor-pointer items-start gap-3 rounded-md border p-3">
          <input
            type="radio"
            name="antigravityPermissionMode"
            checked={selected === mode}
            onChange={() => writeUserPreference('antigravityPermissions', { permissionMode: mode })}
            className="mt-1"
          />
          <span>
            <span className="block font-medium">{t(`chat:codex.modes.${mode}`)}</span>
            <span className="text-sm text-muted-foreground">{t(`permissions.antigravity.${mode}`)}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
