import { useEffect, useState } from 'react';
import { CloudUpload, Loader2, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useExplorerPush } from '@/modules/project-workspace/hooks/useExplorerPush';
import { api, readApiJson } from '@/shared/api';
import { getStoredAuthUserId } from '@/shared/authToken';

type PushTarget = {
  repository: string;
  name: string;
  remote?: string;
} & (
  | { id: string; remote: string; branch: string; remoteBranch: string; destination: string }
  | { error: string; code?: string; id?: never }
);

/** WorkspaceExplorer renders this control for the current project on both desktop and mobile. */
export default function ExplorerQuickPush({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  // Keep target discovery independent of the file tree's loading state.
  const [targets, setTargets] = useState<PushTarget[] | null>(null);
  const account = getStoredAuthUserId();
  const storageKey = 'explorer-push-target:' + JSON.stringify([account, projectId]);
  // Restore this tab's chosen destination only if Git still reports the same branch and push URL.
  const [selection, setSelection] = useState(() => {
    try { return sessionStorage.getItem(storageKey) || ''; } catch { return ''; }
  });
  const { attempt, submit, dismiss } = useExplorerPush(account, projectId, selection);
  const pushing = attempt?.status === 'pending';
  // An unsent edit takes precedence over the message retained for a failed push.
  const [draft, setDraft] = useState<string | null>(null);
  const message = draft ?? (attempt && 'message' in attempt ? attempt.message : '');
  // Discovery errors can outlive the old selection when Git reports a changed destination.
  const [discoveryError, setDiscoveryError] = useState('');
  const staleAttempt = attempt?.status === 'error' && attempt.code === 'STALE_TARGET' ? attempt : undefined;

  // Each refresh starts a new lookup. Remember which rejection already invalidated the choices.
  const [revision, setRevision] = useState<{ rejection?: typeof staleAttempt }>({});
  if (staleAttempt && revision.rejection !== staleAttempt) {
    setRevision({ rejection: staleAttempt });
    setDiscoveryError(t('quickPush.errors.STALE_TARGET', { defaultValue: staleAttempt.detail }));
    setDraft(previous => previous ?? staleAttempt.message);
    setTargets(null);
  }

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await api.git.quickPushTargets(projectId, { signal: controller.signal });
        const data = await readApiJson<{ targets: PushTarget[] }>(response);
        if (controller.signal.aborted) return;
        setTargets(data.targets);
        setSelection(previous => data.targets.some(target => target.id === previous)
          ? previous : data.targets.length === 1 ? data.targets[0].id || '' : '');
      } catch (error) {
        if (!controller.signal.aborted) {
          setTargets([]);
          setDiscoveryError(error instanceof Error ? error.message : String(error));
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [projectId, revision]);

  const target = targets?.find(option => option.id === selection);
  const reload = () => {
    setTargets(null);
    setRevision({});
  };

  function chooseTarget(id: string) {
    setSelection(id);
    setDiscoveryError('');
    try { sessionStorage.setItem(storageKey, id); } catch { /* The current selection still works in memory. */ }
  }

  function submitSelected() {
    if (!target?.id || pushing) return;
    // Also remember automatically selected targets when leaving during the request.
    chooseTarget(target.id);
    setDraft(null);
    void submit(target.repository, message);
  }

  let feedback = discoveryError;
  if (!feedback && attempt?.status === 'error') {
    feedback = attempt.code === 'COMMITTED_PUSH_FAILED'
      ? t('quickPush.localOnly', { detail: attempt.detail })
      : t(`quickPush.errors.${attempt.code}`, { defaultValue: attempt.detail, detail: attempt.detail });
  } else if (!feedback && attempt?.status === 'success') {
    feedback = t(`quickPush.${attempt.result}`);
  }
  const hasError = Boolean(discoveryError) || attempt?.status === 'error';
  const unavailable = targets?.length === 1 && 'error' in targets[0] ? targets[0] : null;
  const label = t('quickPush.target');
  return (
    <form className="mt-2 space-y-1.5" onSubmit={event => { event.preventDefault(); submitSelected(); }}>
      <div className="flex items-center gap-1">
        <select aria-label={label} value={selection} disabled={pushing || !targets?.length}
          title={target?.id ? `${target.name} · ${target.branch} → ${target.destination} · ${target.remoteBranch}` : label}
          onChange={event => chooseTarget(event.target.value)}
          className="h-7 min-w-0 flex-1 rounded border border-border bg-background px-1 text-xs text-foreground">
          <option value="">{targets === null ? t('quickPush.loading') : targets.length ? label : t('quickPush.noRepositories')}</option>
          {targets?.map(option => 'destination' in option ? (
            <option key={option.id} value={option.id}>
              {option.name} · {option.remote}
            </option>
          ) : (
            <option disabled key={JSON.stringify([option.repository, option.remote])}>
              {option.name} · {option.remote && `${option.remote} · `}{t(`quickPush.errors.${option.code}`, { defaultValue: option.error })}
            </option>
          ))}
        </select>
        <button type="button" disabled={pushing || targets === null} title={t('quickPush.refresh')} aria-label={t('quickPush.refresh')}
          onClick={() => { setDiscoveryError(''); dismiss(); reload(); }}
          className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent disabled:opacity-50">
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>
      {unavailable && <p className="text-xs text-muted-foreground">
        {t(`quickPush.errors.${unavailable.code}`, { defaultValue: unavailable.error })}
      </p>}
      {target?.id && <p className="break-all text-[11px] leading-tight text-muted-foreground">{target.destination} · {target.remoteBranch}</p>}
      <div className="flex gap-1">
        <input value={message} disabled={!target?.id || pushing} aria-label={t('quickPush.message')} placeholder={t('quickPush.message')}
          onChange={event => setDraft(event.target.value)}
          className="h-7 min-w-0 flex-1 rounded border border-border bg-background px-2 text-xs" />
        <button type="submit" disabled={!target?.id || pushing} title={t('quickPush.hint')}
          className="inline-flex shrink-0 items-center gap-1 rounded bg-primary px-2 text-xs font-medium text-primary-foreground disabled:opacity-50">
          {pushing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudUpload className="h-3.5 w-3.5" />}
          {pushing ? t('quickPush.pushing') : t('quickPush.submit')}
        </button>
      </div>
      {feedback && <p role={hasError ? 'alert' : 'status'}
        className={`max-h-28 overflow-y-auto whitespace-pre-wrap break-words text-xs ${hasError ? 'text-destructive' : 'text-muted-foreground'}`}>
        {feedback}
      </p>}
    </form>
  );
}
