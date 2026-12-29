import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { CopyButton } from '../../apps/miniapp/src/ui';
import { MINIAPP_FA } from '../../apps/miniapp/src/i18n/miniapp.fa';
afterEach(() => vi.unstubAllGlobals());
it.each([undefined, { writeText: vi.fn().mockRejectedValue(new Error('denied')) }])(
  'offers manual selection on clipboard failure',
  async (clipboard) => {
    vi.stubGlobal('navigator', { clipboard });
    render(<CopyButton value="12345" label="copy" />);
    fireEvent.click(screen.getByRole('button'));
    expect((await screen.findByRole('alert')).textContent).toContain('12345');
    expect(screen.queryByText(MINIAPP_FA['miniapp.copied'])).toBeNull();
  },
);
it('does not confirm a stale clipboard value', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const view = render(<CopyButton value="100" label="copy" />);
  fireEvent.click(screen.getByRole('button'));
  await screen.findByText(MINIAPP_FA['miniapp.copied']);
  expect(writeText).toHaveBeenCalledWith('100');
  view.rerender(<CopyButton value="200" label="copy" />);
  expect(screen.queryByText(MINIAPP_FA['miniapp.copied'])).toBeNull();
});
