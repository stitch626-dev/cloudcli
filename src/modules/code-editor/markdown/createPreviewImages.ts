import { api } from '@/shared/api';
import { resolvePreviewAsset } from '@/shared/utils';
import type { MarkdownPreviewSource } from '@/shared/types';

/** Used by MarkdownPreview to share authenticated image reads for the lifetime of one document. */
export function createPreviewImages({ filePath, projectPath, projectId }: MarkdownPreviewSource) {
  const cache = new Map<string, Promise<string>>();
  const urls = new Map<string, string>();
  let controller = new AbortController();

  async function fetchImage(key: string, path: string, signal: AbortSignal, width?: 256 | 960) {
    if (!projectId) throw new Error('Missing project identifier');
    const response = width
      ? await api.readFileThumbnail(projectId, path, width, { signal })
      : await api.readFileBlob(projectId, path, { signal });
    if (!response.ok) throw new Error('Unable to read image');
    const blob = await response.blob();
    signal.throwIfAborted();
    const url = URL.createObjectURL(blob);
    urls.set(key, url);
    return url;
  }

  return {
    resolve(reference: string) {
      try {
        return resolvePreviewAsset(reference, filePath, projectPath);
      } catch {
        return null;
      }
    },
    // A dialog can immediately display a preview that is already on screen while the original downloads.
    cachedThumbnail(path: string) {
      return urls.get(JSON.stringify([path, 960])) ?? urls.get(JSON.stringify([path, 256]));
    },
    load(path: string, width?: 256 | 960) {
      const key = JSON.stringify([path, width]);
      const cached = cache.get(key);
      if (cached) return cached;
      if (controller.signal.aborted) controller = new AbortController();
      const request = fetchImage(key, path, controller.signal, width);
      cache.set(key, request);
      // A failed thumbnail can be retried when opened or remounted.
      void request.catch(() => {
        if (cache.get(key) === request) cache.delete(key);
      });
      return request;
    },
    dispose() {
      controller.abort();
      cache.clear();
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
}
