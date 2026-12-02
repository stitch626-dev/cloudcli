import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { ToolRenderer } from '@/modules/chat/tools/ToolRenderer';

test.each([
  ['Write', '报告.MD'],
  ['Edit', 'report.html'],
  ['ApplyPatch', 'plan.markdown'],
])('clicking a completed %s document opens the entire file', (toolName, name) => {
  const filePath = '/repo/' + name;
  const onFileOpen = vi.fn();
  render(<ToolRenderer mode="input" toolName={toolName} onFileOpen={onFileOpen}
    toolInput={JSON.stringify({ file_path: filePath, old_string: 'before', new_string: 'after', content: 'after' })}
    toolResult={{ content: 'Success' }} />);
  fireEvent.click(screen.getByRole('button', { name }));
  expect(onFileOpen.mock.calls).toEqual([[filePath]]);
});

test.each([
  ['script.ts', { content: 'Success' }],
  ['pending.md', undefined],
  ['failed.html', { isError: true, content: 'Failed' }],
])('clicking %s opens the proposed changes', (name, toolResult) => {
  const filePath = '/repo/' + name;
  const onFileOpen = vi.fn();
  render(<ToolRenderer mode="input" toolName="Edit" onFileOpen={onFileOpen}
    toolInput={JSON.stringify({ file_path: filePath, old_string: 'before', new_string: 'after' })}
    toolResult={toolResult} />);
  fireEvent.click(screen.getByRole('button', { name }));
  expect(onFileOpen.mock.calls).toEqual([[filePath, { old_string: 'before', new_string: 'after' }]]);
});
