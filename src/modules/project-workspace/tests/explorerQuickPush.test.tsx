import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import '@/modules/i18n';
import ExplorerQuickPush from '@/modules/project-workspace/ExplorerQuickPush';
import { api } from '@/shared/api';
import { AUTH_SESSION_CLEARED_EVENT } from '@/shared/authToken';

const target = { repository: 'app', name: 'app', branch: 'main', remote: 'gitlab', remoteBranch: 'release', destination: 'gitlab.test/team/app', id: 'first' };
const alternative = { ...target, remote: 'fork', destination: 'github.test/team/app', id: 'second' };

afterEach(() => {
  act(() => { window.dispatchEvent(new Event(AUTH_SESSION_CLEARED_EVENT)); });
  sessionStorage.clear();
  vi.restoreAllMocks();
});

test('requires an explicit target when several exist and keeps a pending push from being submitted twice', async () => {
  vi.spyOn(api.git, 'quickPushTargets').mockResolvedValue(Response.json({ targets: [target, alternative] }));
  let finish!: (response: Response) => void;
  const submit = vi.spyOn(api.git, 'quickPush').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  render(<ExplorerQuickPush projectId="workspace" />);
  await screen.findByRole('option', { name: 'app · gitlab' });
  const button = screen.getByRole('button', { name: 'Commit & push' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'first' } });
  expect(screen.getByText('gitlab.test/team/app · release')).toBeTruthy();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(submit).toHaveBeenCalledExactlyOnceWith('workspace', 'app', 'first', '');
  expect(button.disabled).toBe(true);
  await act(async () => finish(Response.json({ committed: true, upToDate: false })));
  expect(screen.getByRole('status').textContent).toBe('Committed and pushed.');
});

test('shows partial success and allows retry against the same destination', async () => {
  vi.spyOn(api.git, 'quickPushTargets').mockResolvedValue(Response.json({ targets: [target] }));
  const submit = vi.spyOn(api.git, 'quickPush')
    .mockResolvedValueOnce(Response.json({ error: { code: 'COMMITTED_PUSH_FAILED', message: 'non-fast-forward' } }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ committed: false, upToDate: false }));
  render(<ExplorerQuickPush projectId="workspace" />);
  await screen.findByText('gitlab.test/team/app · release');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'fix: update' } });
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Committed locally. Push failed.');
  expect(screen.getByRole('alert').textContent).toContain('non-fast-forward');
  expect(submit).toHaveBeenCalledWith('workspace', 'app', 'first', 'fix: update');
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));
  expect((await screen.findByRole('status')).textContent).toBe('Pushed existing commits.');
});

test('shows conflicting paths and reports when remote changes have been synchronized', async () => {
  vi.spyOn(api.git, 'quickPushTargets').mockResolvedValue(Response.json({ targets: [target] }));
  vi.spyOn(api.git, 'quickPush')
    .mockResolvedValueOnce(Response.json({ error: { code: 'SYNC_CONFLICT', message: 'script.md' } }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ committed: false, upToDate: true, synced: true }));
  render(<ExplorerQuickPush projectId="workspace" />);
  await screen.findByText('gitlab.test/team/app · release');
  const button = screen.getByRole('button', { name: 'Commit & push' });
  fireEvent.click(button);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Your local commits are saved.');
  expect(alert.textContent).toContain('script.md');
  fireEvent.click(button);
  expect((await screen.findByRole('status')).textContent).toContain('Remote changes synchronized.');
});

test('a changed branch reloads the target and requires another click', async () => {
  vi.spyOn(api.git, 'quickPushTargets')
    .mockResolvedValueOnce(Response.json({ targets: [target] }))
    .mockResolvedValueOnce(Response.json({ targets: [alternative] }));
  const submit = vi.spyOn(api.git, 'quickPush')
    .mockResolvedValue(Response.json({ error: { code: 'STALE_TARGET', message: 'Changed' } }, { status: 409 }));
  render(<ExplorerQuickPush projectId="workspace" />);
  await screen.findByText('gitlab.test/team/app · release');
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));
  expect(await screen.findByText('github.test/team/app · release')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('branch or remote changed');
  expect(submit).toHaveBeenCalledTimes(1);
});

test('restores the previously chosen target for the same project in the same tab', async () => {
  vi.spyOn(api.git, 'quickPushTargets').mockImplementation(async () => Response.json({ targets: [target, alternative] }));
  const first = render(<ExplorerQuickPush projectId="workspace" />);
  await screen.findByRole('option', { name: 'app · fork' });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'second' } });
  first.unmount();
  render(<ExplorerQuickPush projectId="workspace" />);
  expect(await screen.findByText('github.test/team/app · release')).toBeTruthy();
});

test('returning to a project follows its pending push through completion without submitting again', async () => {
  vi.spyOn(api.git, 'quickPushTargets').mockImplementation(async () => Response.json({ targets: [target] }));
  let finish!: (response: Response) => void;
  const push = vi.spyOn(api.git, 'quickPush').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const panel = (id: string) => <ExplorerQuickPush key={id} projectId={id} />;
  const view = render(panel('project-a'));
  await screen.findByText('gitlab.test/team/app · release');
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));

  view.rerender(panel('project-b'));
  await screen.findByText('gitlab.test/team/app · release');
  expect((screen.getByRole('button', { name: 'Commit & push' }) as HTMLButtonElement).disabled).toBe(false);
  view.rerender(panel('project-a'));
  await screen.findByText('gitlab.test/team/app · release');
  const pending = screen.getByRole('button', { name: 'Pushing…' }) as HTMLButtonElement;
  expect(pending.disabled).toBe(true);
  fireEvent.click(pending);
  await act(async () => finish(Response.json({ committed: true, upToDate: false })));
  expect(screen.getByRole('status').textContent).toBe('Committed and pushed.');

  view.rerender(panel('project-b'));
  expect(screen.queryByRole('status')).toBeNull();
  view.rerender(panel('project-a'));
  expect(await screen.findByText('Committed and pushed.')).toBeTruthy();
  expect(push).toHaveBeenCalledExactlyOnceWith('project-a', 'app', 'first', '');
});

test('restores a failure received while away only for its destination and retains the message for retry', async () => {
  vi.spyOn(api.git, 'quickPushTargets').mockImplementation(async () => Response.json({ targets: [target, alternative] }));
  let finish!: (response: Response) => void;
  const push = vi.spyOn(api.git, 'quickPush')
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json({ committed: false, upToDate: false }));
  const first = render(<ExplorerQuickPush projectId="failure" />);
  await screen.findByRole('option', { name: 'app · gitlab' });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: target.id } });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'fix: update' } });
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));
  first.unmount();
  await act(async () => finish(Response.json({
    error: { code: 'COMMITTED_PUSH_FAILED', message: 'non-fast-forward' },
  }, { status: 409 })));

  render(<ExplorerQuickPush projectId="failure" />);
  await screen.findByText('gitlab.test/team/app · release');
  expect(screen.getByRole('alert').textContent).toContain('Committed locally. Push failed.');
  fireEvent.change(screen.getByRole('combobox'), { target: { value: alternative.id } });
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: target.id } });
  expect(screen.getByRole('alert').textContent).toContain('non-fast-forward');
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('fix: update');
  fireEvent.click(screen.getByRole('button', { name: 'Commit & push' }));
  expect(await screen.findByText('Pushed existing commits.')).toBeTruthy();
  expect(push).toHaveBeenCalledTimes(2);
  expect(push).toHaveBeenLastCalledWith('failure', 'app', target.id, 'fix: update');
});
