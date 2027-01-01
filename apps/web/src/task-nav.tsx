import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { clearRuntimeVars, setRuntimeVars } from './appearance/runtime-vars';
import { formatNumber } from './format';
import { t } from './i18n/web.fa';
import { isCurrent, type NavEntry } from './nav';
import { sumCounters, type NavCounter, type NavCounters } from './nav-counters';
import { useLinkHandler } from './router';
import { TASK_LINKS_GROUP, arrangeByTask, taskIcon, taskLabel } from './task-nav-map';
import type { PlacedGroup, PlacedSection } from './task-nav-map';
import { Icon } from './ui/icons';

/**
 * The task-based menu (R11), the default one. The groups stay in place: a group opens its pages
 * in a panel BESIDE the sidebar, so nothing in the menu moves; in the narrow screen's drawer
 * there is no room beside it and the pages open under the group.
 *
 * Two states a group can be in are drawn apart: `here`, the group that holds the page in view,
 * and expanded, the group whose panel is open. Only `here` uses the accent.
 */
export function TaskNav({
  entries,
  currentPath,
  counters,
  collapsed,
  drawer,
  searching,
  onIntent,
  onVisit,
}: {
  /** Already filtered by permission, and by the menu's search when there is one. */
  entries: readonly NavEntry[];
  currentPath: string;
  counters: NavCounters;
  collapsed: boolean;
  drawer: boolean;
  searching: boolean;
  onIntent?: ((path: string) => void) | undefined;
  onVisit: () => void;
}) {
  const bands = arrangeByTask(entries);
  const [open, setOpen] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const byKeyboard = useRef(false);
  const panelId = useId();
  const shown = bands.flatMap((band) => band.groups).find((group) => group.key === open);

  const close = (restore: boolean) => {
    setOpen(null);
    if (restore) origin.current?.focus({ preventScroll: true });
  };
  useEffect(() => setOpen(null), [currentPath, drawer, collapsed, searching]);

  const isOpen = shown !== undefined && !searching;
  useLayoutEffect(() => {
    const from = origin.current;
    const node = panel.current;
    if (!isOpen || from === null || node === null) return undefined;
    const zone = from.closest<HTMLElement>('.nav');
    let frame: number | undefined;
    const schedule = () => {
      frame ??= requestAnimationFrame(place);
    };
    const place = () => {
      frame = undefined;
      const edge = from.closest('.sidebar')?.getBoundingClientRect();
      if (edge === undefined) return;
      const top = Math.max(
        12,
        Math.min(window.innerHeight - node.offsetHeight - 12, from.getBoundingClientRect().top - 7),
      );
      setRuntimeVars('flyout', {
        '--tn-top': `${Math.round(top)}px`,
        '--tn-side': `${Math.round(window.innerWidth - edge.left + 10)}px`,
      });
    };
    const outside = (event: Event) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !node.contains(target) &&
        area.current?.contains(target) !== true
      )
        close(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      close(true);
    };
    if (drawer) {
      // Bring the opened group to the top of the menu's own scroll area, never the page's.
      if (zone !== null)
        zone.scrollTop += from.getBoundingClientRect().top - zone.getBoundingClientRect().top - 6;
    } else {
      place();
      window.addEventListener('resize', schedule);
      zone?.addEventListener('scroll', schedule, { passive: true });
      if (byKeyboard.current) node.querySelector('a')?.focus({ preventScroll: true });
    }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('resize', schedule);
      zone?.removeEventListener('scroll', schedule);
      if (frame !== undefined) cancelAnimationFrame(frame);
      clearRuntimeVars('flyout');
    };
  }, [open, isOpen, drawer]);

  const list = (sections: readonly PlacedSection[]) => (
    <TaskLinks
      sections={sections}
      counters={counters}
      currentPath={currentPath}
      collapsed={collapsed}
      onIntent={onIntent}
      onVisit={(keyboard) => {
        // The panel goes with its links: a keyboard keeps its place on the group's own button.
        close(keyboard && !drawer);
        onVisit();
      }}
    />
  );

  if (searching)
    return (
      <div className="tn-searchhits">
        {bands
          .flatMap((band) => band.groups)
          .map((group) => (
            <div key={group.key} role="group" aria-label={t(group.title)}>
              <strong>{t(group.title)}</strong>
              {list([{ title: null, entries: group.entries }])}
            </div>
          ))}
      </div>
    );

  const head = (group: PlacedGroup) => {
    const expanded = open === group.key;
    const here = group.entries.some((entry) => isCurrent(entry.path, currentPath));
    const total = sumCounters(group.entries, counters);
    const spoken = total === undefined ? undefined : counterText(total);
    return (
      <div key={group.key} className="tn-group">
        <button
          type="button"
          className={`tn-navitem${here ? ' here' : ''}`}
          aria-label={
            spoken === undefined
              ? t(group.title)
              : t('web.tn_group_waiting')
                  .replace('{group}', t(group.title))
                  .replace('{waiting}', spoken)
          }
          title={spoken ?? (collapsed ? t(group.title) : undefined)}
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          onClick={(event) => {
            origin.current = event.currentTarget;
            // A click with no pointer behind it is Enter or Space.
            byKeyboard.current = event.detail === 0;
            setOpen(expanded ? null : group.key);
          }}
          onKeyDown={(event) => {
            // Towards the panel, which opens on the left of a right-hand sidebar.
            if (event.key !== 'ArrowLeft' || drawer) return;
            event.preventDefault();
            origin.current = event.currentTarget;
            byKeyboard.current = true;
            if (expanded) panel.current?.querySelector('a')?.focus();
            else setOpen(group.key);
          }}
        >
          <Icon name={group.icon} size={17} />
          <span className="tn-name">{t(group.title)}</span>
          {total !== undefined && <CountBadge counter={total} />}
          <Icon name="chevron" size={13} className="tn-chev" />
        </button>
        {drawer && expanded && (
          <div className="tn-mobileitems" ref={panel} id={panelId}>
            {list(group.sections)}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="tn-categories" ref={area}>
      {bands.map((band) => {
        const links = band.groups.filter((group) => group.key === TASK_LINKS_GROUP);
        const groups = band.groups.filter((group) => group.key !== TASK_LINKS_GROUP);
        return (
          <div key={band.title} className="tn-band">
            {links.map((group) => (
              <div key={group.key} className="tn-mainlinks">
                {list(group.sections)}
              </div>
            ))}
            {groups.length > 0 && (
              <div className="tn-section">
                <span>{t(band.title)}</span>
              </div>
            )}
            {groups.map(head)}
          </div>
        );
      })}
      {shown !== undefined &&
        !drawer &&
        createPortal(
          <div
            className="tn-flyout"
            role="region"
            id={panelId}
            aria-label={t(shown.title)}
            ref={panel}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowRight') return;
              event.preventDefault();
              close(true);
            }}
          >
            <div className="tn-flyhead">
              <Icon name={shown.icon} size={19} />
              <strong>{t(shown.title)}</strong>
              <button
                type="button"
                className="btn ghost icon sm"
                aria-label={t('web.tn_close')}
                onClick={() => close(true)}
              >
                <Icon name="x" size={16} />
              </button>
            </div>
            {list(shown.sections)}
          </div>,
          document.body,
        )}
    </div>
  );
}

function TaskLinks({
  sections,
  counters,
  currentPath,
  collapsed,
  onIntent,
  onVisit,
}: {
  sections: readonly PlacedSection[];
  counters: NavCounters;
  currentPath: string;
  collapsed: boolean;
  onIntent?: ((path: string) => void) | undefined;
  /** `keyboard`: the page was chosen with Enter rather than a pointer. */
  onVisit: (keyboard: boolean) => void;
}) {
  const onLink = useLinkHandler();
  const describedBy = useId();
  return (
    <div className="tn-links">
      {sections.map((part, at) => (
        <Fragment key={part.title ?? at}>
          {part.title !== null && <div className="tn-sub">{t(part.title)}</div>}
          {part.entries.map((entry) => {
            const counter = counters[entry.id];
            const countId = `${describedBy}-${entry.id}`;
            return (
              <a
                key={entry.id}
                href={entry.path}
                title={collapsed ? taskLabel(entry) : undefined}
                aria-current={isCurrent(entry.path, currentPath) ? 'page' : undefined}
                {...(counter === undefined ? {} : { 'aria-describedby': countId })}
                onClick={(event) => {
                  const plain = !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
                  onLink(event);
                  if (plain) onVisit(event.detail === 0);
                }}
                onPointerEnter={() => onIntent?.(entry.path)}
                onFocus={() => onIntent?.(entry.path)}
              >
                <Icon name={taskIcon(entry)} size={16} />
                <span className="tn-text">{taskLabel(entry)}</span>
                {counter !== undefined && <CountBadge counter={counter} id={countId} />}
              </a>
            );
          })}
        </Fragment>
      ))}
    </div>
  );
}

/** The count in words: what it is made of when that is known, else the figure (a floor as one). */
export function counterText(counter: NavCounter): string {
  if (counter.detail !== undefined) return counter.detail;
  const count = formatNumber(counter.count);
  return counter.atLeast === true
    ? t('web.nav_counter_at_least_spoken').replace('{count}', count)
    : count;
}

/**
 * The figure as it is seen, and as it is heard when that says more: a count at the server's cap
 * is a floor ("1,000 or more"), and the payments count names the two queues behind it.
 */
export function CounterFigure({ counter }: { counter: NavCounter }) {
  const count = formatNumber(counter.count);
  if (counter.atLeast !== true && counter.detail === undefined) return count;
  return (
    <>
      <span aria-hidden="true">
        {counter.atLeast === true ? t('web.nav_counter_at_least').replace('{count}', count) : count}
      </span>
      <span className="visually-hidden">{counterText(counter)}</span>
    </>
  );
}

function CountBadge({ counter, id }: { counter: NavCounter; id?: string }) {
  return (
    <span className={`tn-count ${counter.tone ?? ''}`} title={counter.detail} id={id}>
      <CounterFigure counter={counter} />
    </span>
  );
}
