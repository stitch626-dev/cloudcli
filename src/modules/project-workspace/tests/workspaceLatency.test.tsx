import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import '@/modules/i18n';
import WorkspaceLatency from '@/modules/project-workspace/WorkspaceLatency';
import { api } from '@/shared/api';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test('reports a completed round trip and checks the next response before showing a value', async () => {
  const health = vi.spyOn(api, 'health')
    .mockResolvedValueOnce(Response.json({ status: 'ok' }))
    .mockResolvedValueOnce(Response.json({}));
  render(<WorkspaceLatency />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByText(/^\d+ ms$/)).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(15_000));
  expect(screen.getByText('Unavailable')).toBeTruthy();
  expect(health).toHaveBeenCalledTimes(2);
});

test('times out, pauses in the background, and resumes immediately when visible', async () => {
  const health = vi.spyOn(api, 'health').mockImplementation(signal => new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const { unmount } = render(<WorkspaceLatency />);
  await act(() => vi.advanceTimersByTimeAsync(8_000));
  expect(screen.getByText('Timed out')).toBeTruthy();

  hidden.mockReturnValue(true);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(health).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(health).toHaveBeenCalledTimes(2);
  unmount();
  expect(health.mock.calls[1][0]?.aborted).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(health).toHaveBeenCalledTimes(2);
});
