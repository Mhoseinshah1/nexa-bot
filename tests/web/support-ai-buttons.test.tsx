import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SUPPORT_AI_BUTTON_POLICY, SUPPORT_AI_TEMPLATE_KEYS } from '@nexa/contracts';
import { SupportAiButtonsCard } from '../../apps/web/src/pages/support-ai-buttons';
import { t } from '../../apps/web/src/i18n/web.fa';
import { renderPage, stubApi } from './harness';

const key = 'support.ai.button_policy';
const row = {
  key,
  source: 'TENANT',
  version: 3,
  updatedAt: null,
  updatedByAdminId: null,
  description: 'fixture',
  zeroMeaning: 'NOT_APPLICABLE',
  mutability: 'RUNTIME',
  classification: 'PUBLIC',
  configures: null,
  consumer: 'ACTIVE',
  storedValueInvalid: false,
  value: {
    ...DEFAULT_SUPPORT_AI_BUTTON_POLICY,
    buttons: { [SUPPORT_AI_TEMPLATE_KEYS.buttonHuman]: { visible: true, label: 'همکار پشتیبانی' } },
  },
};

describe('Support AI buttons settings', () => {
  it('edits a saved label through the native drawer', async () => {
    const api = stubApi([
      { url: '/settings', body: { settings: [row] } },
      { url: `/settings/${key}`, method: 'POST', body: { setting: row, changed: true } },
    ]);
    renderPage(<SupportAiButtonsCard mayEdit />);
    fireEvent.change(await screen.findByRole('textbox', { name: t('web.sai_buttons_search') }), {
      target: { value: 'همکار پشتیبانی' },
    });
    fireEvent.click(screen.getByText(/^پشتیبانی و پیگیری درخواست/));
    fireEvent.click(screen.getByRole('button', { name: t('web.sai_buttons_edit_label') }));
    const drawer = screen.getByRole('dialog', { name: 'همکار پشتیبانی' });
    fireEvent.change(screen.getByLabelText(t('web.sai_buttons_edit_label')), {
      target: { value: 'پشتیبانی انسانی' },
    });
    fireEvent.keyDown(drawer, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: t('web.save') }));
    await waitFor(() => expect(api.calls.some((call) => call.method === 'POST')).toBe(true));
    expect(api.calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      expectedVersion: 3,
      value: {
        buttons: {
          [SUPPORT_AI_TEMPLATE_KEYS.buttonHuman]: { visible: true, label: 'پشتیبانی انسانی' },
        },
      },
    });
  });

  it('saves versioned visibility without losing a saved button label', async () => {
    const api = stubApi([
      { url: '/settings', body: { settings: [row] } },
      { url: `/settings/${key}`, method: 'POST', body: { setting: row, changed: true } },
    ]);
    renderPage(<SupportAiButtonsCard mayEdit />);
    fireEvent.click(await screen.findByRole('switch', { name: t('web.sai_buttons_visibility') }));
    fireEvent.click(screen.getByRole('button', { name: t('web.save') }));
    await waitFor(() => expect(api.calls.some((call) => call.method === 'POST')).toBe(true));
    expect(api.calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      expectedVersion: 3,
      value: { ...row.value, visible: false },
    });
  });
});
