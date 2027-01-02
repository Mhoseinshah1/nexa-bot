import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MiniAppApi } from '../../apps/miniapp/src/api';
import { MINIAPP_FA } from '../../apps/miniapp/src/i18n/miniapp.fa';
import { ConnectionWords } from '../../apps/miniapp/src/screens/connection-words';

/** «کلمات اتصال» in the Mini App: asked for, shown, copied, and gone again. */
const state = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../apps/miniapp/src/app', () => ({ useApp: () => state.ctx }));

const PHRASE = 'amber basil cedar delta';
const SERVICE = '01900000-0000-7000-8000-00000000c001';
let answer: { status: number; body: unknown };
let asked: string[];

beforeEach(() => {
  answer = { status: 200, body: { phrase: PHRASE, linkAllowed: false } };
  asked = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      asked.push(`${init.method ?? 'GET'} ${url}`);
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    }),
  );
  state.ctx = { api: new MiniAppApi('01900000-0000-7000-8000-00000000a001') };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const show = async () => {
  render(<ConnectionWords serviceId={SERVICE} />);
  fireEvent.click(screen.getByRole('button', { name: MINIAPP_FA['miniapp.words_show'] }));
  await act(async () => {
    await vi.waitFor(() => expect(asked).toHaveLength(1));
  });
};

describe('Mini App connection words', () => {
  it('asks nothing until tapped, then shows the words and stores them nowhere', async () => {
    const view = render(<ConnectionWords serviceId={SERVICE} />);
    expect(asked).toEqual([]);
    view.unmount();
    await show();
    expect(await screen.findByTestId('connection-words')).toHaveTextContent(PHRASE);
    expect(asked).toEqual([
      expect.stringMatching(new RegExp(`^POST .*/services/${SERVICE}/words$`)),
    ]);
    for (const store of [localStorage, sessionStorage])
      expect(JSON.stringify({ ...store })).not.toContain('amber');
    fireEvent.click(screen.getByRole('button', { name: MINIAPP_FA['miniapp.words_hide'] }));
    expect(screen.queryByText(PHRASE)).toBeNull();
  });

  it('takes the words off the screen after three minutes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await show();
    await screen.findByTestId('connection-words');
    act(() => vi.advanceTimersByTime(180_001));
    expect(screen.queryByTestId('connection-words')).toBeNull();
  });

  it('says so when copying is refused, and the words stay readable', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => Promise.reject(new Error('no'))) },
    });
    await show();
    fireEvent.click(await screen.findByRole('button', { name: MINIAPP_FA['miniapp.words_copy'] }));
    expect(await screen.findByText(MINIAPP_FA['miniapp.service_copy_failed'])).toBeVisible();
    expect(screen.getByTestId('connection-words')).toHaveTextContent(PHRASE);
  });

  it('offers the link only where the owner allows it', async () => {
    answer = { status: 200, body: { phrase: null, linkAllowed: false } };
    await show();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      MINIAPP_FA['miniapp.words_unavailable'],
    );
  });

  it('a failed request is a sentence, never a half-shown phrase', async () => {
    answer = { status: 503, body: {} };
    await show();
    expect((await screen.findByRole('alert')).textContent).not.toBe('');
    expect(screen.queryByTestId('connection-words')).toBeNull();
  });
});
