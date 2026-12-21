import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MINIAPP_API_PREFIX } from '@nexa/contracts';
import { MiniAppApi } from '../../apps/miniapp/src/api';
import { t } from '../../apps/miniapp/src/i18n/t';
import { DigitalOrderReveal } from '../../apps/miniapp/src/screens/digital-order-reveal';

const bot = '01900000-0000-7000-8000-00000000a001';
const target = {
  orderId: '01900000-0000-7000-8000-00000000a002',
  allocationId: '01900000-0000-7000-8000-00000000a003',
};
const syntheticDelivery = 'synthetic-order-delivery';
const open = () =>
  fireEvent.click(screen.getByRole('button', { name: t('miniapp.digital_delivery_reveal') }));
const signedIn = () => {
  sessionStorage.setItem(`nexa.miniapp.session.${bot}`, 'synthetic-session');
  return new MiniAppApi(bot);
};

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe('digital order reveal card', () => {
  it('does not request delivery until asked and transmits only an authenticated, identified reveal', async () => {
    const fetch = vi.fn(async () => Response.json({ code: syntheticDelivery }));
    vi.stubGlobal('fetch', fetch);
    render(<DigitalOrderReveal api={signedIn()} {...target} />);
    expect(fetch).not.toHaveBeenCalled();
    open();
    const delivery = await screen.findByText(syntheticDelivery);
    expect(delivery).toHaveAttribute('dir', 'ltr');
    expect(fetch).toHaveBeenCalledWith(
      `${MINIAPP_API_PREFIX}/digital-orders/${target.orderId}/allocations/${target.allocationId}/reveal`,
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer synthetic-session',
          'idempotency-key': expect.any(String),
        }),
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: t('miniapp.digital_delivery_hide') }));
    expect(screen.queryByText(syntheticDelivery)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps content hidden after a refusal without displaying raw error text', async () => {
    const fetch = vi.fn(async () =>
      Response.json({ error: { message: 'synthetic private refusal' } }, { status: 404 }),
    );
    vi.stubGlobal('fetch', fetch);
    render(<DigitalOrderReveal api={signedIn()} {...target} />);
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      t('miniapp.digital_delivery_unavailable'),
    );
    expect(screen.queryByText('synthetic private refusal')).toBeNull();
  });

  it('discards a pending response when the user leaves the visible document', async () => {
    let finish!: (response: Response) => void;
    const fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    render(<DigitalOrderReveal api={signedIn()} {...target} />);
    open();
    fireEvent.click(screen.getByRole('button', { name: t('miniapp.digital_delivery_reveal') }));
    expect(fetch).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    hidden.mockReturnValue(false);
    await act(async () => {
      finish(Response.json({ code: syntheticDelivery }));
    });
    expect(screen.queryByText(syntheticDelivery)).toBeNull();
    hidden.mockRestore();
  });

  it('discards an old in-flight reveal when the API instance changes for the same allocation', async () => {
    let finish!: (response: Response) => void;
    const fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const { rerender } = render(<DigitalOrderReveal api={signedIn()} {...target} />);
    open();
    expect(fetch).toHaveBeenCalledTimes(1);

    sessionStorage.setItem(`nexa.miniapp.session.${bot}`, 'replacement-session');
    rerender(<DigitalOrderReveal api={new MiniAppApi(bot)} {...target} />);
    await act(async () => {
      finish(Response.json({ code: syntheticDelivery }));
    });
    expect(screen.queryByText(syntheticDelivery)).toBeNull();
    expect(
      screen.getByRole('button', { name: t('miniapp.digital_delivery_reveal') }),
    ).toBeEnabled();
  });

  it('clears revealed content when the mounted API signs in to a new session', async () => {
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({ code: syntheticDelivery }))
      .mockResolvedValueOnce(
        Response.json({ token: 'replacement-session', expiresAt: '2026-12-22T00:00:00Z' }),
      );
    vi.stubGlobal('fetch', fetch);
    const api = signedIn();
    render(<DigitalOrderReveal api={api} {...target} />);
    open();
    expect(await screen.findByText(syntheticDelivery)).toBeInTheDocument();

    await act(async () => api.signIn('synthetic-login'));
    expect(screen.queryByText(syntheticDelivery)).toBeNull();
    expect(
      screen.getByRole('button', { name: t('miniapp.digital_delivery_reveal') }),
    ).toBeEnabled();
  });

  it('renders no affordance for a missing session or invalid allocation', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { rerender } = render(<DigitalOrderReveal api={new MiniAppApi(bot)} {...target} />);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<DigitalOrderReveal api={signedIn()} {...target} allocationId="" />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
