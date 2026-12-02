import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { getStoredAuthUserId } from '@/shared/authToken';
import type { Project } from '@/shared/types';

const PINS_CHANGED = 'cloudcli-file-pins-changed';
const memoryPins = new Map<string, string>();

function subscribe(listener: () => void) {
  window.addEventListener(PINS_CHANGED, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(PINS_CHANGED, listener);
    window.removeEventListener('storage', listener);
  };
}

function read(key: string) {
  if (memoryPins.has(key)) return memoryPins.get(key)!;
  try { return localStorage.getItem(key) ?? '[]'; } catch { return '[]'; }
}

function parse(serialized: string): Set<string> {
  try {
    const value: unknown = JSON.parse(serialized);
    if (Array.isArray(value)) return new Set(value.filter((path): path is string => typeof path === 'string'));
  } catch { /* Ignore a malformed preference. */ }
  return new Set();
}

export function usePinnedFiles(project: Project | null) {
  const root = project?.path || project?.fullPath || '';
  const userId = getStoredAuthUserId();
  const key = 'file-tree-pins:' + JSON.stringify([userId, project?.projectId, root]);
  const serialized = useSyncExternalStore(subscribe, () => read(key));
  const paths = useMemo(() => parse(serialized), [serialized]);
  const ancestors = useMemo(() => {
    const dirs = new Set<string>();
    const separator = root.includes('\\') ? '\\' : '/';
    const prefix = root.endsWith(separator) ? root : root + separator;
    for (const path of paths) {
      if (!path.startsWith(prefix)) continue;
      for (let i = path.indexOf(separator, prefix.length); i !== -1; i = path.indexOf(separator, i + 1)) {
        dirs.add(path.slice(0, i));
      }
    }
    return dirs;
  }, [paths, root]);

  const update = useCallback((change: (current: Set<string>) => void) => {
    const current = parse(read(key));
    change(current);
    const value = JSON.stringify([...current]);
    // Unidentified sessions and browsers with storage disabled keep pins in memory.
    if (userId === null) memoryPins.set(key, value);
    else {
      try {
        if (current.size) localStorage.setItem(key, value);
        else localStorage.removeItem(key);
        memoryPins.delete(key);
      } catch { memoryPins.set(key, value); }
    }
    window.dispatchEvent(new Event(PINS_CHANGED));
  }, [key, userId]);

  const togglePin = (path: string) => update(current => {
    if (current.has(path)) current.delete(path);
    else current.add(path);
  });
  const changePath = (oldPath: string, newPath?: string) => update(current => {
    const separator = root.includes('\\') ? '\\' : '/';
    for (const path of [...current]) {
      if (path !== oldPath && !path.startsWith(oldPath + separator)) continue;
      current.delete(path);
      if (newPath) current.add(newPath + path.slice(oldPath.length));
    }
  });
  return { paths, ancestors, togglePin, changePath };
}
