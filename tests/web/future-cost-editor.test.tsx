import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { FUTURE_COST_RULES_SETTING, settingDefinition } from '@nexa/contracts';
import { SettingsPage } from '../../apps/web/src/pages/settings';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, setting, stubApi } from './harness';

async function openRules(mayEdit: boolean, mayEditOwnerSettings: boolean) {
  const key = FUTURE_COST_RULES_SETTING;
  const row = setting({
    key,
    version: 3,
    source: 'TENANT',
    configures: null,
    value: settingDefinition(key).defaultValue,
  });
  const api = stubApi([
    { url: '/settings', body: { settings: [row] } },
    { url: '/settings/' + key, method: 'POST', body: { setting: row, changed: true } },
  ]);
  renderPage(
    <SettingsPage mayEditOwnerSettings={mayEditOwnerSettings} mayEdit={mayEdit} denied={false} />,
  );
  const rate = await screen.findByRole('textbox', { name: /هزینهٔ هر گیگابایت/u });
  const options = screen.getAllByRole('checkbox');
  expect(options).toHaveLength(4);
  return { rate, options, posts: () => api.calls.filter((c) => c.method === 'POST') };
}
describe('future native traffic costs', () => {
  it('requires an explicit confirmation of the selected types and valid rate', async () => {
    const { rate, options, posts } = await openRules(true, true);
    expect(rate).toHaveValue('0');
    for (const option of options) {
      expect(option).not.toBeChecked();
      fireEvent.click(option);
    }
    const save = () => fireEvent.click(screen.getByRole('button', { name: 'ذخیره' }));
    save();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(posts()).toHaveLength(0);
    fireEvent.change(rate, { target: { value: '۴۵۰۰' } });
    save();
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText(/4,500/u)).toBeInTheDocument();
    fireEvent.click(dialog.getByText(t('web.feature_confirm_cancel')));
    expect(posts()).toHaveLength(0);
    save();
    fireEvent.click(await screen.findByText(t('web.future_cost_yes')));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toMatchObject({
      expectedVersion: 3,
      value: { sales: true, time: true, trial: true, gift: true, rateToman: 4500 },
    });
  });
  it('lets the owner opt in to time-only estimates at zero', async () => {
    const { rate, posts } = await openRules(true, true);
    expect(rate).toHaveValue('0');
    fireEvent.click(screen.getByRole('checkbox', { name: t('web.estimate_time') }));
    fireEvent.change(rate, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره' }));
    fireEvent.click(await screen.findByText(t('web.future_cost_yes')));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toMatchObject({
      value: { sales: false, time: true, trial: false, gift: false, rateToman: 0 },
    });
  });
  it.each([
    [true, false],
    [false, true],
    [false, false],
  ] as const)(
    'disables the rules without both permissions (edit %s, owner %s)',
    async (edit, owner) => {
      const { rate, options, posts } = await openRules(edit, owner);
      expect(rate).toBeDisabled();
      for (const option of options) expect(option).toBeDisabled();
      expect(posts()).toHaveLength(0);
    },
  );
});
