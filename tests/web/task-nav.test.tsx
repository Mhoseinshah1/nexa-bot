import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { PERMISSION_KEYS, type NavCountersResponse } from '@nexa/contracts';
import { NAV, navPermitted } from '../../apps/web/src/app';
import type { MenuLayout } from '../../apps/web/src/appearance/store';
import { t } from '../../apps/web/src/i18n/web.fa';
import { navCountersFrom, type NavCounters } from '../../apps/web/src/nav-counters';
import { Sidebar } from '../../apps/web/src/shell';
import { TASK_BANDS, arrangeByTask, navMatches } from '../../apps/web/src/task-nav-map';
import { renderPage } from './harness';

/** The task-based menu (R11): the same destinations, search and counts as the classic one. */
const placed = TASK_BANDS.flatMap((b) => b.groups.flatMap((g) => g.sections.flatMap((s) => s.ids)));
const ids = (entries: readonly { id: string }[]) => entries.map((one) => one.id).sort();

function sidebar(menu: MenuLayout, currentPath = '/', counters: NavCounters = {}, entries = NAV) {
  return renderPage(
    <Sidebar
      entries={entries}
      currentPath={currentPath}
      collapsed={false}
      onToggle={() => undefined}
      theme="system"
      onTheme={() => undefined}
      counters={counters}
      menu={menu}
    />,
  );
}
const paths = (root: HTMLElement) =>
  [...root.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).sort();

describe('the arrangement', () => {
  it('places every entry of the navigation once, deliberately', () => {
    expect(new Set(placed).size).toBe(placed.length);
    expect([...placed].sort()).toEqual(ids(NAV));
  });

  it.each(['tasks', 'classic'] as const)(
    'respects the permission matrix for all 68 destinations in %s',
    (menu) => {
      expect(NAV).toHaveLength(68);
      for (const permissions of [PERMISSION_KEYS, ['payments.view'] as const, [] as const]) {
        const owner = permissions === PERMISSION_KEYS;
        const permitted = NAV.filter((entry) =>
          navPermitted(entry, permissions, owner ? ['owner'] : []),
        );
        const view = sidebar(menu, '/', {}, permitted);
        const visible = new Set(paths(view.container));
        for (const button of view.container.querySelectorAll(
          '.tn-navitem[aria-expanded], .nav-group-head[aria-expanded]',
        )) {
          if (button.getAttribute('aria-expanded') === 'false') fireEvent.click(button);
          for (const href of paths(document.body)) visible.add(href);
        }
        for (const entry of NAV) {
          const keys = typeof entry.permission === 'string' ? [entry.permission] : entry.permission;
          const expected =
            owner ||
            (!entry.ownerOnly &&
              (keys === null || keys.some((key) => permissions.some((p) => p === key))));
          expect(visible.has(entry.path), entry.path).toBe(expected);
        }
        expect(visible.has('/data-export')).toBe(owner);
        view.unmount();
      }
    },
  );

  it('shows exactly the permitted entries, and an unplaced one in the last group', () => {
    const permitted = NAV.filter((entry) => navPermitted(entry, ['payments.view']));
    const shown = arrangeByTask(permitted).flatMap((b) => b.groups.flatMap((g) => g.entries));
    expect(ids(shown)).toEqual(ids(permitted));
    const added = { ...NAV[0]!, id: 'a-new-page', path: '/a-new-page' };
    const last = arrangeByTask([...NAV, added])
      .at(-1)
      ?.groups.at(-1);
    expect(last?.entries.map((one) => one.id)).toContain('a-new-page');
  });
});

describe('search', () => {
  it.each(['رسید', 'مشتری', 'تم رنگ', 'support', 'بک اپ', 'سوالات متداول', 'پرداخت'])(
    'finds the same pages in both menus for %s',
    (query) => {
      const found = (menu: MenuLayout) => {
        const view = sidebar(menu);
        fireEvent.change(within(view.container).getByLabelText(t('web.nav_search')), {
          target: { value: query },
        });
        const list = paths(view.container.querySelector('.nav') as HTMLElement);
        view.unmount();
        return list;
      };
      const tasks = found('tasks');
      expect(tasks.length).toBeGreaterThan(0);
      expect(found('classic')).toEqual(tasks);
      expect(tasks).toEqual(
        NAV.filter((entry) => navMatches(entry, query))
          .map((entry) => entry.path)
          .sort(),
      );
    },
  );
});

describe('a group', () => {
  it('opens its pages beside the menu, and is told apart from the group of the page in view', () => {
    const { container } = sidebar('tasks', '/users');
    const current = screen.getByRole('button', { name: t('web.tn_customers') });
    const other = screen.getByRole('button', { name: t('web.tn_infra') });
    expect(current).toHaveClass('here');
    expect(current).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(other);
    expect(other).toHaveAttribute('aria-expanded', 'true');
    expect(other).not.toHaveClass('here');
    const panel = screen.getByRole('region', { name: t('web.tn_infra') });
    expect(container.contains(panel)).toBe(false);
    expect(paths(panel)).toEqual(['/hosting', '/panel-health', '/panels', '/providers']);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: t('web.tn_infra') })).toBeNull();
    expect(document.activeElement).toBe(other);
  });

  it('keeps a keyboard’s place when one of its pages is chosen', () => {
    sidebar('tasks', '/users');
    const other = screen.getByRole('button', { name: t('web.tn_infra') });
    fireEvent.click(other);
    const panel = screen.getByRole('region', { name: t('web.tn_infra') });
    // Enter on a link is a click with no pointer behind it.
    fireEvent.click(within(panel).getAllByRole('link')[0] as HTMLElement, { detail: 0 });
    expect(screen.queryByRole('region', { name: t('web.tn_infra') })).toBeNull();
    expect(document.activeElement).toBe(other);
  });
});

describe('the payments count', () => {
  const answer = (receiptsAwaitingReview: number, paymentsUnknown: number) =>
    navCountersFrom({
      counters: { receiptsAwaitingReview, paymentsUnknown },
    } as unknown as NavCountersResponse);

  it('adds two disjoint queues once and says what they are, in both menus', () => {
    const counters = answer(3, 1);
    const words = '۳ رسید در انتظار بررسی و ۱ پرداخت با نتیجهٔ نامعلوم';
    expect(counters['payments']).toMatchObject({ count: 4, detail: words });
    const tasks = sidebar('tasks', '/', counters);
    const finance = tasks.getByRole('button', { name: new RegExp(words, 'u') });
    expect(finance).toHaveTextContent('۴');
    tasks.unmount();
    const classic = sidebar('classic', '/payments', counters);
    expect(classic.container.querySelector('.cnt')).toHaveAttribute('title', words);
    expect(classic.container.querySelector('.cnt')).toHaveTextContent('۴');
  });

  it.each(['classic', 'tasks'] as const)(
    'refreshes both queues and clears stale badges in %s',
    (menu) => {
      const Test = ({ r, u }: { r: number; u: number }) => (
        <Sidebar
          entries={NAV}
          currentPath="/payments"
          collapsed={false}
          onToggle={() => undefined}
          theme="system"
          onTheme={() => undefined}
          counters={answer(r, u)}
          menu={menu}
        />
      );
      const view = renderPage(<Test r={3} u={1} />);
      const count = () => view.container.querySelector('.cnt,.tn-count');
      expect(count()).toHaveTextContent('۴');
      view.rerender(<Test r={0} u={1} />);
      expect(count()).toHaveTextContent('۱');
      view.rerender(<Test r={0} u={0} />);
      expect(count()).toBeNull();
    },
  );

  it('names only the queue that has something in it', () => {
    expect(answer(2, 0)['payments']?.detail).toBe('۲ رسید در انتظار بررسی');
    expect(answer(0, 5)['payments']?.detail).toBe('۵ پرداخت با نتیجهٔ نامعلوم');
    expect(answer(0, 0)['payments']).toBeUndefined();
  });
});
