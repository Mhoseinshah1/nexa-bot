import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PanelBlocksCard, ServiceBlocksCard } from '../../apps/web/src/pages/rickpanel-blocks';
import { restrictionCopyFa } from '@nexa/i18n';
import { t } from '../../apps/web/src/i18n/web.fa';
import { navigate } from '../../apps/web/src/router';
import { LeaveGuardHost } from '../../apps/web/src/ui/kit';
import { renderPage, stubApi } from './harness';

const id = '018f0416-8c4b-7f27-b3ef-6f0628b85ffc';
const route = `/panels/${id}/blocks`;

function setup(globalWriteAllowed: boolean, remainsEditable = true) {
  const categories = [
    { key: 'dynamic-key', name: 'Provider catalogue item' },
    { key: 'instagram', name: 'Instagram' },
  ];
  const api = stubApi([
    { url: `/panels/${id}/settings`, method: 'GET', body: { settings: [] } },
    {
      url: route,
      method: 'GET',
      body: {
        outcome: 'READY',
        state: { categories: [], editable: true },
        categories,
        globalWriteAllowed,
      },
    },
    {
      url: route,
      method: 'POST',
      body: {
        outcome: remainsEditable ? 'CHANGED' : 'LOCKED',
        state: {
          categories: remainsEditable ? ['dynamic-key', 'instagram'] : [],
          editable: remainsEditable,
        },
        categories,
      },
    },
  ]);
  renderPage(<PanelBlocksCard panelId={id} mayEdit={true} mayWriteGlobal={true} />);
  fireEvent.click(screen.getByRole('button', { name: t('web.rickpanel_blocks_refresh') }));
  return api;
}

describe('RickPanel administrator-wide restrictions', () => {
  it('requires confirmation with the full account impact before writing', async () => {
    const api = setup(true);
    const first = await screen.findByRole('button', { name: /Provider catalogue item/ });
    const second = screen.getByRole('button', { name: /اینستاگرام/ });
    const save = screen.getByRole('button', { name: new RegExp(restrictionCopyFa.save) });
    expect(save).toBeDisabled();
    fireEvent.click(first);
    expect(save).toHaveTextContent('(1)');
    fireEvent.click(screen.getByRole('button', { name: new RegExp(restrictionCopyFa.cancel) }));
    expect(first).toHaveAttribute('aria-pressed', 'false');
    expect(save).toBeDisabled();
    fireEvent.click(first);
    fireEvent.click(second);
    expect(save).toHaveTextContent('(2)');
    expect(api.calls.filter(({ method }) => method === 'POST')).toHaveLength(0);
    fireEvent.click(save);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText(t('web.rickpanel_blocks_global_confirm'))).toBeVisible();
    expect(api.calls.filter(({ method }) => method === 'POST')).toHaveLength(0);
    fireEvent.click(
      within(dialog).getByRole('button', { name: t('web.rickpanel_blocks_confirm') }),
    );
    await waitFor(() =>
      expect(api.calls.find(({ method }) => method === 'POST')).toMatchObject({
        body: {
          changes: [
            { category: 'dynamic-key', blocked: true },
            { category: 'instagram', blocked: true },
          ],
          confirmGlobal: true,
          idempotencyKey: expect.any(String),
        },
      }),
    );
    const changed = await screen.findByRole('button', {
      name: /Provider catalogue item/,
      pressed: true,
    });
    expect(changed).toBeEnabled();
    expect(
      api.calls.filter((call) => call.url.endsWith(route) && call.method === 'GET'),
    ).toHaveLength(1);
  });

  it('keeps local cancellation available when the provider revokes global editing', async () => {
    const api = setup(true, false);
    const category = await screen.findByRole('button', { name: /Provider catalogue item/ });
    fireEvent.click(category);
    fireEvent.click(screen.getByRole('button', { name: /ثبت تغییرات/ }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: t('web.rickpanel_blocks_confirm'),
      }),
    );
    expect(await screen.findByText(restrictionCopyFa.locked)).toBeVisible();
    const refresh = screen.getByRole('button', { name: t('web.rickpanel_blocks_refresh') });
    expect(refresh).toBeDisabled();
    expect(category).toBeDisabled();
    const cancel = screen.getByRole('button', { name: /لغو تغییرات/ });
    expect(cancel).toBeEnabled();
    fireEvent.click(cancel);
    expect(refresh).toBeEnabled();
    expect(category).toBeDisabled();
    expect(api.calls.filter(({ method }) => method === 'POST')).toHaveLength(1);
  });

  it('shows the provider catalogue read-only when the installation may share the account', async () => {
    const api = setup(false);
    const category = await screen.findByRole('button', { name: /Provider catalogue item/ });
    expect(category).toBeDisabled();
    expect(api.calls.filter(({ method }) => method === 'POST')).toHaveLength(0);
  });
});

it('shows a fresh service cooldown and keeps the draft when the whole save is rejected', async () => {
  const url = `/services/${id}/blocks`;
  const categories = [
    { key: 'instagram', name: 'Instagram' },
    { key: 'unknown', name: 'Other category' },
  ];
  const state = { categories: [], inherited: [], effective: [] };
  const api = stubApi([
    { url, method: 'GET', body: { outcome: 'READY', categories, state } },
    {
      url,
      method: 'POST',
      body: {
        outcome: 'RATE_LIMITED',
        categories,
        state: { ...state, cooldown: { instagram: 61 } },
      },
    },
  ]);
  renderPage(
    <>
      <ServiceBlocksCard serviceId={id} mayEdit />
      <LeaveGuardHost />
    </>,
  );
  fireEvent.click(screen.getByRole('button', { name: t('web.rickpanel_blocks_refresh') }));
  const instagram = await screen.findByRole('button', { name: /اینستاگرام/ });
  fireEvent.click(instagram);
  fireEvent.click(screen.getByRole('button', { name: /Other category/ }));
  const save = screen.getByRole('button', { name: /ثبت تغییرات/ });
  act(() => navigate('/elsewhere'));
  expect(await screen.findByText(t('web.unsaved_question'))).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: t('web.unsaved_stay') }));
  fireEvent.click(save);
  expect(await screen.findByText(restrictionCopyFa.locked)).toBeVisible();
  expect(screen.getByText(restrictionCopyFa.cooldownHeading)).toBeVisible();
  expect(screen.getByText(/۲ دقیقه/)).toBeVisible();
  expect(instagram).toBeDisabled();
  expect(instagram).toHaveTextContent('🟢 آزاد');
  expect(save).toBeDisabled();
  expect(save).toHaveTextContent('(2)');
  expect(screen.queryByText(restrictionCopyFa.changed)).not.toBeInTheDocument();
  expect(api.calls.filter(({ method }) => method === 'POST')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: restrictionCopyFa.discardLocked }));
  expect(save).toBeEnabled();
  expect(save).toHaveTextContent('(1)');
  expect(instagram).toBeDisabled();
  expect(screen.getByRole('button', { name: /Other category/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(api.calls.filter(({ method }) => method === 'POST')).toHaveLength(1);
});
