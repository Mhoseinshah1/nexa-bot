import { t } from '../i18n/web.fa';
import { currencyLabel, formatDecimalText, formatNumber } from '../format';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  PANEL_PAGE_MAX,
  type ResellerMinimumRow as Report,
  type ResellerTierSummaryResponse as Tier,
} from '@nexa/contracts';
import { fetchPanels } from '../api/client';
import { Drawer } from '../ui/overlays';
import { Badge, Button, Progress } from '../ui/kit';
import { Icon } from '../ui/icons';
const amt = (m: Report['achieved']) => formatDecimalText(m.amount);
export function Goal({
  item,
  full = false,
  show,
}: {
  item?: Report | undefined;
  full?: boolean;
  show?: () => void;
}) {
  if (!item) return <span className="muted">—</span>;
  const reached = item.state === 'ACHIEVED';
  const percent =
    item.progressBasisPoints === null ? null : Math.floor(item.progressBasisPoints / 100);
  const remain = item.remaining ? amt(item.remaining) : '';
  const unit = currencyLabel(item.achieved.currency);
  const label =
    item.state === 'NOT_ACTIVE'
      ? t('web.reseller_goal_suspended')
      : item.state === 'NO_MINIMUM'
        ? t('web.reseller_goal_none')
        : reached
          ? t('web.reseller_goal_reached')
          : t('web.reseller_goal_remaining').replace('{amount}', `${remain} ${unit}`);
  const contents = (
    <>
      <span className="rgoal-sum">
        <span>
          <strong>{amt(item.achieved)}</strong>
          {item.minimum && (
            <>
              {' '}
              {t('web.progress_of')} {amt(item.minimum)}
            </>
          )}{' '}
          {unit}
        </span>
        <b className={reached ? 'rgoal-done' : undefined}>
          {percent !== null ? formatNumber(percent) + t('web.percent_sign') : label}
        </b>
      </span>
      {percent !== null && (
        <Progress
          value={item.progressBasisPoints ?? 0}
          max={10_000}
          tone={reached ? 'ok' : 'info'}
          label={label}
        />
      )}
      {full && item.minimum && (
        <span className="rgoal-sum">
          <span>{label}</span>
          <span>
            {item.source === 'RESELLER' ? t('web.reseller_goal_own') : t('web.reseller_goal_tier')}
          </span>
        </span>
      )}
    </>
  );
  return full ? (
    <div className="rgoal-goal rgoal-expanded">
      <strong>{t('web.reseller_goal_title')}</strong>
      {contents}
    </div>
  ) : (
    <button
      type="button"
      title={`${label} · ${t('web.reseller_sales_detail')}`}
      className="rgoal-goal"
      onClick={show}
    >
      {contents}
    </button>
  );
}
export function PanelCount({
  tier,
  allowed,
  open,
}: {
  tier: Tier;
  allowed: boolean;
  open: () => void;
}) {
  const [active, set] = useState(false);
  const panels = useQuery({
    queryKey: ['panels', 'for-grants'],
    queryFn: () => fetchPanels({ limit: PANEL_PAGE_MAX }),
    enabled: allowed,
  });
  const grants = tier.grants.filter((g) => g.kind === 'PANEL');
  const all = grants.some((g) => g.subject === null);
  const selected = (panels.data?.panels ?? []).filter(
    (r) => all || grants.some((g) => g.subject === r.id),
  );
  const count = selected.filter((p) => p.status === 'ACTIVE').length;
  const summary =
    grants.length === 0
      ? t('web.word_none')
      : // A list longer than one page cannot be counted here, so only the grants are.
        !allowed || panels.data === undefined || panels.data.nextCursor !== null
        ? all
          ? t('web.word_all')
          : formatNumber(grants.length) + ` ${t('web.word_panel')}`
        : (all ? `${t('web.reseller_panels_all')} ` : '') +
          formatNumber(count) +
          ` ${t('web.word_active')}`;
  return (
    <>
      <button
        type="button"
        className="rgoal-grants"
        onClick={() => set(true)}
        aria-label={t('web.reseller_panels_of')
          .replace('{name}', tier.name)
          .replace('{summary}', summary)}
      >
        {summary}
        <Icon name="chevronLeft" size={13} />
      </button>
      <Drawer
        open={active}
        onClose={() => set(false)}
        title={t('web.reseller_panels_title').replace('{name}', tier.name)}
        foot={
          <Button
            onClick={() => {
              set(false);
              open();
            }}
          >
            {t('web.reseller_products_and_grants')}
          </Button>
        }
      >
        <div className="rgoal-panel-list">
          {!allowed ? (
            <p>{t('web.reseller_panels_denied')}</p>
          ) : selected.length === 0 ? (
            <p>{t('web.reseller_panels_none')}</p>
          ) : (
            selected.map((x) => (
              <div key={x.id}>
                <strong dir="ltr">{x.name}</strong>
                <span>{x.providerName}</span>
                <Badge dot tone={x.status === 'ACTIVE' ? 'ok' : 'neutral'}>
                  {x.status === 'ACTIVE' ? t('web.word_active') : t('web.word_inactive')}
                </Badge>
              </div>
            ))
          )}
        </div>
      </Drawer>
    </>
  );
}
export function ProductsLabel({ tier, open }: { tier: Tier; open: () => void }) {
  const grants = tier.grants.filter((g) => g.kind === 'PRODUCT' || g.kind === 'CATEGORY');
  const cats = grants.filter((g) => g.kind === 'CATEGORY').length;
  const products = grants.length - cats;
  const summary =
    grants.length === 0
      ? t('web.word_none')
      : grants.some((g) => g.subject === null)
        ? t('web.word_all')
        : [
            products && formatNumber(products) + ` ${t('web.word_product')}`,
            cats && formatNumber(cats) + ` ${t('web.word_category')}`,
          ]
            .filter(Boolean)
            .join(t('web.list_separator'));
  return (
    <button type="button" className="rgoal-grants" onClick={open}>
      {summary}
      <Icon name="chevronLeft" size={13} />
    </button>
  );
}
