import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiJson } from '@/shared/api';
import { Button, Input } from '@/shared/ui';

type Preview = { id: string; path: string };

/** Used by the Browser workspace to render a local HTTP project in an isolated browser frame. */
export function ProjectPreview() {
  const { t } = useTranslation('settings');
  // Keep the edited port independent of the page currently on screen.
  const [port, setPort] = useState('7861');
  // Only a completed authenticated request can provide an embeddable URL.
  const [preview, setPreview] = useState<Preview | null>(null);
  // Pending and error states give feedback when a local listener is unavailable.
  const [pending, setPending] = useState(false);
  // A failed attempt leaves the previously opened preview usable.
  const [error, setError] = useState('');
  const generation = useRef(0);
  const activeId = useRef<string | null>(null);

  useEffect(() => () => {
    generation.current += 1;
    if (activeId.current) void api.projectPreview.close(activeId.current).catch(() => {});
  }, []);

  async function open(event: FormEvent) {
    event.preventDefault();
    const request = ++generation.current;
    setPending(true);
    setError('');
    try {
      const response = await api.projectPreview.open(Number(port));
      const next = await readApiJson<Preview>(response);
      if (request !== generation.current) {
        void api.projectPreview.close(next.id).catch(() => {});
        return;
      }
      if (activeId.current) void api.projectPreview.close(activeId.current).catch(() => {});
      activeId.current = next.id;
      setPreview(next);
    } catch {
      if (request === generation.current) setError(t('projectPreview.unavailable', { port }));
    } finally {
      if (request === generation.current) setPending(false);
    }
  }

  const samePort = preview?.path.endsWith(`/proxy/${port}/`);
  const actionLabel = samePort ? 'projectPreview.refresh' : 'projectPreview.open';
  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <form onSubmit={open} className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <label htmlFor="project-preview-port" className="text-sm">{t('projectPreview.port')}</label>
        <Input id="project-preview-port" type="number" min={1024} max={65535} step={1} required
          value={port} onChange={(e) => setPort(e.target.value)} className="h-8 w-24" />
        <Button type="submit" size="sm" disabled={pending}>
          {samePort ? <RefreshCw className="h-4 w-4" /> : <ExternalLink className="h-4 w-4" />}
          {t(pending ? 'projectPreview.opening' : actionLabel)}
        </Button>
      </form>
      {error && <p role="alert" className="px-4 py-2 text-sm text-destructive">{error}</p>}
      {preview && <iframe title={t('projectPreview.title')} src={preview.path}
        sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" className="min-h-0 w-full flex-1 border-0 bg-white" />}
    </section>
  );
}
