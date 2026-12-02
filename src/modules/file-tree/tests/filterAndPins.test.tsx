import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import FileTree from '@/modules/file-tree/FileTree';
import { usePinnedFiles } from '@/modules/file-tree/hooks/usePinnedFiles';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { FileTreeNode } from '@/shared/types';

const { snapshot } = vi.hoisted(() => ({ snapshot: vi.fn() }));
vi.mock('@/shared/api', () => ({ api: { getFileTreeSnapshot: snapshot } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string) => fallback || key }),
}));
const project = { projectId: 'demo', fullPath: '/demo', displayName: 'demo' };
const entry = (path: string, type: 'file' | 'directory'): FileTreeNode => ({ path, name: path.split('/').at(-1)!, type });
const root = [entry('/demo/scripts', 'directory'), entry('/demo/notes', 'directory')];
const scripts = [entry('/demo/scripts/scenes', 'directory'), entry('/demo/scripts/read.md', 'file')];
const scenes = [entry('/demo/scripts/scenes/key.md', 'file')];
const notes = [entry('/demo/notes/log.md', 'file')];
const renderTree = (onFileOpen = vi.fn()) => render(<FileTree selectedProject={project} onFileOpen={onFileOpen} />, { wrapper: UiPreferencesProvider });
const search = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } });
let account = 0;
beforeEach(() => {
  localStorage.setItem('auth-token', 'e30.' + btoa(JSON.stringify({ userId: ++account })) + '.sig');
  snapshot.mockReset().mockImplementation(async (_id, _options, directory) => ({
    ok: true,
    json: async () => ({ rootPath: directory || '/demo', truncated: true,
      directories: directory === '/demo/scripts/scenes' ? [{ path: directory, children: scenes }] : [
        { path: '/demo', children: root }, { path: '/demo/scripts', children: scripts }, { path: '/demo/notes', children: notes },
      ] }),
  }));
});

test('matching folders browse unfiltered lazy children and clearing restores the exact browsing expansion', async () => {
  renderTree();
  fireEvent.click(await screen.findByText('notes'));
  search('ScRiPt');
  fireEvent.click(screen.getByText('scripts'));
  expect(screen.getByText('read.md')).toBeTruthy();
  fireEvent.click(screen.getByText('scenes'));
  expect(await screen.findByText('key.md')).toBeTruthy();
  fireEvent.click(screen.getByText('scripts'));
  expect(screen.queryByText('read.md')).toBeNull();
  search('key');
  expect(screen.getByText('key.md')).toBeTruthy();
  expect(screen.queryByText('read.md')).toBeNull();
  fireEvent.click(screen.getByText('scripts'));
  expect(screen.queryByText('key.md')).toBeNull();
  search('k');
  search('');
  expect(screen.getByText('log.md')).toBeTruthy();
  expect(screen.queryByText('scenes')).toBeNull();
  search('read');
  fireEvent.click(screen.getByRole('button', { name: 'Collapse All' }));
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  expect(screen.getByText('log.md')).toBeTruthy();
  expect(screen.queryByText('read.md')).toBeNull();
});

test('pins from results survive remount, folders expand separately, and files open from the pinned section', async () => {
  const open = vi.fn();
  const view = renderTree(open);
  await screen.findByText('scripts');
  search('read');
  fireEvent.contextMenu(screen.getByText('read.md'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Pin' }));
  search('notes');
  fireEvent.click(screen.getByRole('button', { name: 'Pin' }));
  fireEvent.click(screen.getByRole('button', { name: 'fileTree.clearSearch' }));
  view.unmount();
  renderTree(open);
  const pins = within(await screen.findByRole('region', { name: 'Pinned' }));
  fireEvent.click(pins.getByText('notes'));
  expect(screen.getAllByText('log.md')).toHaveLength(1);
  fireEvent.click(pins.getByText('read.md'));
  expect(open).toHaveBeenCalledWith('/demo/scripts/read.md');
  fireEvent.contextMenu(pins.getByText('read.md'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Unpin' }));
  expect(pins.queryByText('read.md')).toBeNull();
});

test('a pinned file, directory and expanded child copy their actual path without opening the row', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    const open = vi.fn();
    renderTree(open);
    fireEvent.click(await screen.findByText('scripts'));
    for (const name of ['scripts', 'read.md']) {
      fireEvent.contextMenu(screen.getByText(name));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Pin' }));
    }
    const pins = within(screen.getByRole('region', { name: 'Pinned' }));
    const row = (path: string) => within(pins.getAllByTitle(path).at(-1)!.parentElement!);
    for (const path of ['/demo/scripts', '/demo/scripts/read.md']) {
      fireEvent.click(row(path).getByRole('button', { name: 'Copy Path' }));
      expect(writeText).toHaveBeenLastCalledWith(path);
    }
    expect(pins.queryByText('scenes')).toBeNull();
    fireEvent.click(pins.getByText('scripts'));
    fireEvent.contextMenu(pins.getByText('scenes'));
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy Path' }));
    expect(writeText).toHaveBeenLastCalledWith('/demo/scripts/scenes');
    expect(open).not.toHaveBeenCalled();
    await screen.findByText('Path copied to clipboard');
  } finally {
    if (previous) Object.defineProperty(navigator, 'clipboard', previous);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

test('renaming or deleting a folder updates its pins and descendants only within their project and account', () => {
  const hook = renderHook(({ selected }) => usePinnedFiles(selected), { initialProps: { selected: project } });
  act(() => {
    for (const path of ['/demo/a', '/demo/a/file', '/demo/ab/file']) hook.result.current.togglePin(path);
    hook.result.current.changePath('/demo/a', '/demo/moved');
  });
  expect([...hook.result.current.paths].sort()).toEqual(['/demo/ab/file', '/demo/moved', '/demo/moved/file']);
  hook.rerender({ selected: { ...project, projectId: 'second' } });
  expect(hook.result.current.paths.size).toBe(0);
  hook.rerender({ selected: project });
  act(() => hook.result.current.changePath('/demo/moved'));
  expect([...hook.result.current.paths]).toEqual(['/demo/ab/file']);
  localStorage.setItem('auth-token', 'e30.' + btoa(JSON.stringify({ userId: ++account })) + '.sig');
  hook.rerender({ selected: project });
  expect(hook.result.current.paths.size).toBe(0);
});
