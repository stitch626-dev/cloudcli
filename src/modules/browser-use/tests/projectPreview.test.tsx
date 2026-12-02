import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ProjectPreview } from '@/modules/browser-use/ProjectPreview';
import { api } from '@/shared/api';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

test('opens an isolated page and revokes its grant on close', async () => {
  const path = '/api/project-preview/test/proxy/7861/';
  const open = vi.spyOn(api.projectPreview, 'open').mockResolvedValue(Response.json({ id: 'test', path }, { status: 201 }));
  const close = vi.spyOn(api.projectPreview, 'close').mockResolvedValue(new Response(null, { status: 204 }));
  const ui = render(<ProjectPreview />);
  fireEvent.click(screen.getByRole('button'));
  const frame = await screen.findByTitle('projectPreview.title');
  expect(open).toHaveBeenCalledWith(7861);
  expect(frame.getAttribute('src')).toBe(path);
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
  ui.unmount();
  await waitFor(() => expect(close).toHaveBeenCalledWith('test'));
});
