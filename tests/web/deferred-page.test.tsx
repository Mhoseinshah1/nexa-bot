import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { deferredPage } from '../../apps/web/src/deferred-page';
import { t } from '../../apps/web/src/i18n/web.fa';

it('shares a code load across two intents and navigation, preserving edits on shell updates', async () => {
  const load = vi.fn(async () => ({ label }: { label: string }) => <input aria-label={label} />);
  const Form = deferredPage('Form', load);
  Form.preload();
  Form.preload();
  const view = render(<Form label="draft" />);
  const input = await screen.findByLabelText('draft');
  fireEvent.change(input, { target: { value: 'typed' } });
  view.rerender(<Form label="draft" />);
  expect(screen.getByDisplayValue('typed')).toBe(input);
  expect(load).toHaveBeenCalledTimes(1);
});

it('offers a manual reload on an expired chunk and keeps other forms alive', async () => {
  const load = vi.fn(async () => {
    throw new Error('article no longer served');
  });
  const Section = deferredPage('Section', load);
  render(
    <>
      <input defaultValue="draft" />
      <Section />
    </>,
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(t('web.load_version'));
  expect(screen.getByDisplayValue('draft')).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(1);
});
