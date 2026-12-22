import { useQuery } from '@tanstack/react-query';
import { fetchDigitalAdminOrders, fetchDigitalInventory } from '../api/client';
import { t } from '../i18n/web.fa';
import type { NavEntry } from '../nav';
import { useLinkHandler } from '../router';
import { Card, Empty, Num, PageHead, PermissionDeniedState, StateSwitch } from '../ui/kit';
import { Icon } from '../ui/icons';
import { RecordLink } from '../ui/record-ref';
import { DIGITAL_ADMIN_ORDERS_PATH, fulfillmentLabel } from './digital-admin-orders';
import { DIGITAL_INVENTORY_QUERY_KEY } from './digital-inventory';
import { STATE_LABELS } from './orders';

export function DigitalSectionCards({ links }: { readonly links: readonly NavEntry[] }) {
  const followLink = useLinkHandler();
  if (links.length === 0) return null;
  return (
    <nav className="grid-2" aria-label={t('web.navgroup_virtual_services')}>
      {links.map((link) => (
        <Card key={link.id}>
          <a className="row" href={link.path} onClick={followLink}>
            <Icon name={link.icon} />
            {t(link.label)}
          </a>
        </Card>
      ))}
    </nav>
  );
}

export function DigitalOverviewPage({
  links,
  mayViewInventory,
  mayViewOrders,
}: {
  readonly links: readonly NavEntry[];
  readonly mayViewInventory: boolean;
  readonly mayViewOrders: boolean;
}) {
  if (links.length === 0) return <PermissionDeniedState />;

  return (
    <>
      <PageHead title={t('web.digital_overview')} />
      <DigitalSectionCards links={links} />
      {mayViewOrders ? <RecentOrders /> : null}
      {mayViewInventory ? <InventorySummary /> : null}
    </>
  );
}

function RecentOrders() {
  const orders = useQuery({
    queryKey: ['digital-admin-orders', {}, null],
    queryFn: () => fetchDigitalAdminOrders(null, {}),
  });
  const items = orders.data?.items;
  return (
    <Card title={t('web.digital_overview_recent_orders')}>
      <StateSwitch
        query={orders}
        isEmpty={items?.length === 0}
        empty={<Empty title={t('web.digital_orders_empty')} />}
      >
        {items === undefined ? null : (
          <ul>
            {items.slice(0, 5).map((order) => (
              <li key={order.id}>
                <RecordLink
                  href={`${DIGITAL_ADMIN_ORDERS_PATH}/${encodeURIComponent(order.id)}`}
                  id={order.id}
                  code={order.code}
                  copy={false}
                />{' '}
                <span>{t(STATE_LABELS[order.state])}</span>{' '}
                <span>{t(fulfillmentLabel(order.fulfillment))}</span>
              </li>
            ))}
          </ul>
        )}
      </StateSwitch>
    </Card>
  );
}

function InventorySummary() {
  const inventory = useQuery({
    queryKey: DIGITAL_INVENTORY_QUERY_KEY,
    queryFn: fetchDigitalInventory,
  });
  const variants = inventory.data?.variants;
  return (
    <Card title={t('web.digital_overview_inventory_preview')}>
      <StateSwitch
        query={inventory}
        isEmpty={variants?.length === 0}
        empty={<Empty title={t('web.digital_inventory_no_variants')} />}
      >
        {variants === undefined ? null : (
          <ul aria-label={t('web.digital_inventory_available')}>
            {variants.slice(0, 5).map((variant) => (
              <li key={variant.id}>
                {variant.productTitle} / {variant.title} <Num value={variant.availableCount} />
              </li>
            ))}
          </ul>
        )}
      </StateSwitch>
    </Card>
  );
}
