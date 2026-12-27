import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  API_PREFIX,
  WELCOME_IMAGE_FLAG,
  WELCOME_MESSAGE_ROUTES,
  welcomeMessageStateSchema,
  type WelcomeMessageTested,
} from '@nexa/contracts';
import { t } from '../../apps/web/src/i18n/web.fa';
import { WelcomeMessagePage } from '../../apps/web/src/pages/welcome-message';
import { renderPage, stubApi } from './harness';

const image = {
  purpose: 'START_WELCOME',
  mimeType: 'image/png',
  byteLength: 100,
  sha256: 'a'.repeat(64),
  version: 3,
  updatedAt: '2026-09-25T08:30:00.000Z',
};
const state = (patch: Record<string, unknown> = {}) =>
  welcomeMessageStateSchema.parse({
    enabled: true,
    image,
    messages: [
      { key: 'bot.start.welcome', text: 'سلام مینا', length: 9, fits: true },
      { key: 'bot.start.welcome_back', text: 'خوش برگشتی مینا', length: 1500, fits: false },
    ],
    mayTest: true,
    ...patch,
  });
const show = (
  one: ReturnType<typeof state>,
  outcome: WelcomeMessageTested['outcome'] = 'SENT',
  mayEdit = true,
) => {
  const api = stubApi([
    { url: WELCOME_MESSAGE_ROUTES.state, body: one },
    { url: WELCOME_MESSAGE_ROUTES.test, method: 'POST', body: { outcome } },
    {
      url: '/features',
      body: {
        flags: [
          {
            key: WELCOME_IMAGE_FLAG,
            description: 'x',
            enabled: one.enabled,
            source: 'TENANT',
            blastRadius: 'LOCAL',
            version: 1,
            reason: null,
            updatedAt: null,
            updatedByAdminId: null,
            configuration: [],
          },
        ],
      },
    },
    { url: '/templates', body: { templates: [] } },
  ]);
  renderPage(
    <WelcomeMessagePage denied={false} mayEdit={mayEdit} mayViewTemplates mayEditTemplates />,
  );
  return api;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the welcome message page', () => {
  it('shows the picture over the text, and says when a text is too long to go under it', async () => {
    show(state());
    expect(await screen.findByText('سلام مینا')).toBeTruthy();
    expect(
      screen.getByRole('img', { name: t('web.welcome_preview_alt') }).getAttribute('src'),
    ).toBe(`${API_PREFIX}/welcome-message/image?v=3`);
    fireEvent.click(screen.getByText(t('web.welcome_kind_back')));
    expect(await screen.findByText('خوش برگشتی مینا')).toBeTruthy();
    expect(screen.queryByRole('img', { name: t('web.welcome_preview_alt') })).toBeNull();
    expect(screen.getByText(t('web.welcome_too_long'))).toBeTruthy();
  });

  it('sends one test, and does not call an unanswered one delivered', async () => {
    const api = show(state(), 'UNCONFIRMED');
    fireEvent.click(await screen.findByRole('button', { name: t('web.welcome_test') }));
    expect(await screen.findByText(t('web.welcome_test_UNCONFIRMED'))).toBeTruthy();
    const sent = api.calls.filter((call) => call.url.endsWith(WELCOME_MESSAGE_ROUTES.test));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ key: 'bot.start.welcome' });
  });

  it('is text only without a picture, and read only without the permission', async () => {
    show(state({ image: null, enabled: false, mayTest: false }), 'SENT', false);
    expect(await screen.findByText(t('web.welcome_image_none'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('web.welcome_test') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('web.welcome_image_upload') })).toBeNull();
    await waitFor(() => expect(screen.queryByRole('img')).toBeNull());
  });
});
