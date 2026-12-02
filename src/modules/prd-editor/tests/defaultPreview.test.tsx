import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import PRDEditor from '@/modules/prd-editor/PRDEditor';

vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="Document source" value={value} onChange={event => onChange(event.target.value)} />
  ),
}));

test('opening an existing PRD renders it and preserves edits when returning to preview', async () => {
  render(<PRDEditor file={{ name: 'plan.txt', content: '# Release plan' }} onClose={vi.fn()} />);
  await screen.findByRole('heading', { name: 'Release plan' });
  fireEvent.click(screen.getByTitle('Switch to edit mode'));
  fireEvent.change(screen.getByLabelText('Document source'), { target: { value: '# Revised plan' } });
  fireEvent.click(screen.getByTitle('Preview markdown'));
  expect(screen.getByRole('heading', { name: 'Revised plan' })).toBeTruthy();
});

test('creating a new PRD opens the template for editing', () => {
  render(<PRDEditor isNewFile onClose={vi.fn()} />);
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Document source' }).value)
    .toContain('# Product Requirements Document');
});
