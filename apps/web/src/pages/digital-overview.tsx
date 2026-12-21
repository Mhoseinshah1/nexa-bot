import { useQuery } from '@tanstack/react-query';
import { fetchDigitalInventory } from '../api/client';
import { t } from '../i18n/web.fa';
import type { NavEntry } from '../nav';
import { useLinkHandler } from '../router';
import { Card, Empty, Num, PageHead, PermissionDeniedState, StateSwitch } from '../ui/kit';
import { DIGITAL_INVENTORY_QUERY_KEY } from './digital-inventory';

export function DigitalOverviewPage({
  links,
  mayViewInventory,
}: {
  readonly links: readonly NavEntry[];
  readonly mayViewInventory: boolean;
}) {
  const followLink = useLinkHandler();
  if (links.length === 0) return <PermissionDeniedState />;

  return (
    <>
      <PageHead title={t('web.digital_overview')} />
      <Card>
        <ul aria-label={t('web.navgroup_virtual_services')}>
          {links.map((link) => (
            <li key={link.id}>
              <a href={link.path} onClick={followLink}>
                {t(link.label)}
              </a>
            </li>
          ))}
        </ul>
      </Card>
      {mayViewInventory ? <InventorySummary /> : null}
    </>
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
