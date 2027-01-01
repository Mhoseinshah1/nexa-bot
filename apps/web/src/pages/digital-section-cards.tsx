import { t } from '../i18n/web.fa';
import type { NavEntry } from '../nav';
import { useLinkHandler } from '../router';
import { Card } from '../ui/kit';
import { Icon } from '../ui/icons';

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
