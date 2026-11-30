import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PanelBlocksCard } from '../../apps/web/src/pages/rickpanel-blocks';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

const id = '018f0416-8c4b-7f27-b3ef-6f0628b85ffc';
const route = `/panels/${id}/blocks`;

function setup(globalWriteAllowed: boolean) {
  const categories = [{ key: 'dynamic-key', name: 'Provider catalogue item' }];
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
        outcome: 'CHANGED',
        state: { categories: ['dynamic-key'], editable: true },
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
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Provider catalogue item' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText(t('web.rickpanel_blocks_global_confirm'))).toBeVisible();
    expect(api.calls.filter(({ method }) => method === 'POST')).toHaveLength(0);
    fireEvent.click(
      within(dialog).getByRole('button', { name: t('web.rickpanel_blocks_confirm') }),
    );
    await waitFor(() =>
      expect(api.calls.find(({ method }) => method === 'POST')).toMatchObject({
        body: {
          category: 'dynamic-key',
          blocked: true,
          confirmGlobal: true,
          idempotencyKey: expect.any(String),
        },
      }),
    );
    const changed = await screen.findByRole('checkbox', {
      name: 'Provider catalogue item',
      checked: true,
    });
    expect(changed).toBeEnabled();
    expect(
      api.calls.filter((call) => call.url.endsWith(route) && call.method === 'GET'),
    ).toHaveLength(1);
  });

  it('shows the provider catalogue read-only when the installation may share the account', async () => {
    const api = setup(false);
    const category = await screen.findByRole('checkbox', { name: 'Provider catalogue item' });
    expect(category).toBeDisabled();
    expect(api.calls.filter(({ method }) => method === 'POST')).toHaveLength(0);
  });
});
