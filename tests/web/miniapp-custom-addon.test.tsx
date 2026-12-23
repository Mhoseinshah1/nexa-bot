import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MINIAPP_FA } from '../../apps/miniapp/src/i18n/miniapp.fa';
import { MiniAppApi } from '../../apps/miniapp/src/api';
import { ServiceDetail } from '../../apps/miniapp/src/screens/service-detail';

/** W01, W02: the amount a customer names in the Mini App. The server prices it; nothing here does. */
const state = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../apps/miniapp/src/app', () => ({ useApp: () => state.ctx }));

const fa = (key: keyof typeof MINIAPP_FA) => MINIAPP_FA[key];
const GIB = 1024n ** 3n;

const service = (overrides: Record<string, unknown> = {}) => ({
  id: 's1',
  code: 'S1',
  title: 'پلن پایه',
  state: 'ACTIVE',
  username: 'nx1',
  trafficUsedBytes: String(GIB),
  trafficLimitBytes: String(50n * GIB),
  expiresAt: '2026-12-20T00:00:00.000Z',
  usageSyncedAt: '2026-10-25T00:00:00.000Z',
  deviceLimit: 3,
  locationLabel: 'آلمان',
  isTrial: false,
  subscriptionUrl: null,
  working: false,
  actions: ['ADD_TRAFFIC_TIME'],
  qr: false,
  qrKinds: [],
  canChangeLocation: false,
  autoRenew: { offered: false, enabled: false, price: null, leadHours: 24 },
  usageChart: false,
  locationRemaining: null,
  ...overrides,
});

const range = (unit: string, min: number, max: number, step: number) => ({
  unitPrice: { amountMinor: unit, currency: 'IRT' },
  min,
  max,
  step,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a custom amount in the Mini App', () => {
  it('sends the two amounts and no price, and only when both may be chosen', async () => {
    const posted: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const path = url.replace('/miniapp/api/v1', '').split('?')[0]!;
        if (init?.method === 'POST') {
          posted.push(JSON.parse(String(init.body)));
          return new Response(JSON.stringify({ error: { code: 'x', message: 'x' } }), {
            status: 409,
          });
        }
        if (path === '/services/s1')
          return new Response(JSON.stringify(service()), { status: 200 });
        return new Response(
          JSON.stringify({
            kind: 'ADD_TRAFFIC_TIME',
            options: [],
            custom: { traffic: range('3000', 5, 100, 5), time: range('1000', 7, 70, 7) },
          }),
          { status: 200 },
        );
      }),
    );
    state.ctx = {
      api: new MiniAppApi('01900000-0000-7000-8000-00000000a001'),
      me: {},
      refreshMe: vi.fn(async () => undefined),
      navigate: vi.fn(),
      replace: vi.fn(),
      back: vi.fn(),
    };
    render(<ServiceDetail serviceId="s1" />);
    fireEvent.click(await screen.findByText(fa('miniapp.service_action_ADD_TRAFFIC_TIME')));
    const traffic = await screen.findByLabelText(new RegExp('حجم', 'u'));
    const time = screen.getByLabelText(new RegExp('زمان \\(روز\\)', 'u'));
    const go = screen.getByText(fa('miniapp.custom_quote')) as HTMLButtonElement;
    fireEvent.change(traffic, { target: { value: '۱۰' } });
    expect(go.disabled).toBe(true);
    fireEvent.change(time, { target: { value: '6' } });
    expect(go.disabled).toBe(true);
    // Any whole amount between the bounds.
    fireEvent.change(traffic, { target: { value: '۱۱' } });
    fireEvent.change(time, { target: { value: '15' } });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({
      kind: 'ADD_TRAFFIC_TIME',
      addonId: null,
      custom: { trafficGb: 11, days: 15 },
    });
    expect(JSON.stringify(posted[0])).not.toMatch(/price|amountMinor|total/u);
  });
});
