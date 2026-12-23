import { OrderList, StockPreview, DigLink, Mark } from './digital-parts';
import { useQuery } from '@tanstack/react-query';
import { fetchDigitalAdminOrders, fetchDigitalInventory } from '../api/client';
import { t } from '../i18n/web.fa';
import type { NavEntry } from '../nav';
import { useLinkHandler } from '../router';
import { Card, Empty, PageHead, PermissionDeniedState, StateSwitch } from '../ui/kit';
import { Icon } from '../ui/icons';
import { DIGITAL_INVENTORY_QUERY_KEY } from './digital-inventory';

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
  const follow = useLinkHandler();
  if (links.length === 0) return <PermissionDeniedState />;
  return (
    <>
      <PageHead title={t('web.digital_overview')} />
      <div className="dg-overview">
        <div className="dg-sections">
          {mayViewOrders && <RecentOrders />}
          {mayViewInventory && <InventorySummary />}
        </div>
        <nav className="dg-nav" aria-label={t('web.navgroup_virtual_services')}>
          {links.map((entry) => (
            <a href={entry.path} key={entry.id} onClick={follow}>
              <Mark
                name={
                  entry.path.endsWith('/categories')
                    ? 'folder'
                    : entry.path.endsWith('/forms')
                      ? 'content'
                      : entry.icon
                }
              />
              <b>{t(entry.label)}</b>
              <Icon name="chevronLeft" size={13} />
            </a>
          ))}
        </nav>
      </div>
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
    <Card
      title={t('web.digital_orders_latest')}
      actions={<DigLink to="orders">{t('web.digital_orders_all')}</DigLink>}
      className="dg-card"
      tight
    >
      <StateSwitch
        query={orders}
        isEmpty={items?.length === 0}
        empty={<Empty title={t('web.digital_orders_empty')} />}
      >
        {items && <OrderList items={items.slice(0, 5)} />}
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
    <Card
      title={t('web.digital_stock_overview')}
      actions={<DigLink to="inventory">{t('web.digital_stock_manage')}</DigLink>}
      className="dg-card"
      tight
    >
      <StateSwitch
        query={inventory}
        isEmpty={variants?.length === 0}
        empty={<Empty title={t('web.digital_inventory_no_variants')} />}
      >
        {variants && <StockPreview items={variants} />}
      </StateSwitch>
    </Card>
  );
}
