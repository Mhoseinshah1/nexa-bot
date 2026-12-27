import { useApp } from '../app.js';
import { t } from '../i18n/t.js';

export function ShopSwitch({ current }: { current: 'store' | 'digital' }) {
  const { me, outside, navigate, replace } = useApp();
  if (outside || !me.digitalShop) return null;
  return (
    <div className="shop-switch" role="group" aria-label={t('miniapp.store_title')}>
      <button
        type="button"
        aria-pressed={current === 'store'}
        onClick={() => current !== 'store' && replace({ name: 'store' })}
      >
        {t('miniapp.home_vpn_title')}
      </button>
      <button
        type="button"
        aria-pressed={current === 'digital'}
        onClick={() => current !== 'digital' && navigate({ name: 'digital' })}
      >
        {t('miniapp.digital_title')}
      </button>
    </div>
  );
}
