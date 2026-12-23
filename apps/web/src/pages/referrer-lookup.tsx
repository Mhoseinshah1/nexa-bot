import { useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { uuidV7Schema } from '@nexa/contracts';
import { fetchCustomer, fetchCustomers } from '../api/client';
import { t } from '../i18n/web.fa';
import { setQueries, type Route } from '../router';
import { Button, Card, Ltr } from '../ui/kit';
import { Icon } from '../ui/icons';
import { latinDigits } from '../ui/jalali';
import { listRouteKey, useDebouncedApply } from '../ui/list-search';
import { messageFor } from './settings';

const isUuid = (text: string) => uuidV7Schema.safeParse(text).success;
const isTelegramId = (text: string) => /^[1-9]\d{0,19}$/u.test(text);

/**
 * One referrer, found by the Telegram id an operator actually has. The lists are filtered by the
 * customer's internal id, the only filter `GET /referrals` takes, so the Telegram id is looked up
 * first through `GET /customers`. That lookup is charged `users.view`: without it the box takes
 * the internal id alone and no customer request is made.
 */
export function ReferrerLookup({
  route,
  mayFindCustomers,
}: {
  route: Route;
  mayFindCustomers: boolean;
}) {
  const applied = route.query.get('referrerId') ?? '';
  const [draft, setDraft] = useState({ applied, value: applied });
  if (draft.applied !== applied) setDraft({ applied, value: applied });
  const value = draft.value;

  const person = useQuery({
    queryKey: ['customer', applied],
    queryFn: () => fetchCustomer(applied),
    enabled: mayFindCustomers && isUuid(applied),
    select: (data) => data.customer,
  });
  const apply = (referrerId: string) =>
    setQueries(route, [['referrerId', referrerId === '' ? null : referrerId]]);
  const find = useMutation({
    mutationFn: async (telegramUserId: string) => {
      const page = await fetchCustomers({ telegramUserId, limit: 1 });
      return page.customers[0]?.id ?? null;
    },
    onSuccess: (id) => {
      if (id !== null) apply(id);
    },
  });

  const invalid = value !== '' && !isUuid(value) && !(mayFindCustomers && isTelegramId(value));
  // A pasted internal id, or an emptied box, applies itself. A Telegram id waits for the button:
  // every prefix of one is also a valid id, and each would be a customer lookup.
  const debounce = useDebouncedApply({
    wanted: value,
    applied,
    routeKey: listRouteKey(route),
    ready: value === '' || isUuid(value),
    apply: () => apply(value),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (invalid) return;
    if (value === '' || isUuid(value)) apply(value);
    else find.mutate(value);
  };
  const clear = () => {
    find.reset();
    setDraft({ applied, value: '' });
    apply('');
  };
  const label = t(mayFindCustomers ? 'web.referrer_telegram_id' : 'web.referrals_filter_referrer');

  return (
    <Card className="gl-ref">
      <form onSubmit={submit} className="gl-searchrow">
        <div className="lc-input">
          <span className="lc-go">
            <Icon name="user" size={16} />
          </span>
          <input
            id="referrals-referrer"
            aria-label={label}
            aria-invalid={invalid}
            autoComplete="off"
            placeholder={label}
            maxLength={36}
            dir={value === '' ? 'rtl' : 'ltr'}
            value={value}
            onChange={(event) => {
              find.reset();
              setDraft({ applied, value: latinDigits(event.target.value).trim() });
              debounce.edited();
            }}
          />
          {value !== '' && (
            <button
              type="button"
              className="lc-query-x"
              onClick={clear}
              aria-label={t('web.search_clear')}
            >
              <Icon name="x" size={15} />
            </button>
          )}
        </div>
        <Button type="submit" variant="primary" icon="search" disabled={invalid || find.isPending}>
          {t('web.referrer_find')}
        </Button>
        {applied !== '' && (
          <span className="gl-selected">
            {person.data !== undefined && (
              <b>{person.data.firstName ?? <Ltr>{person.data.telegramUserId}</Ltr>}</b>
            )}
            <Button size="sm" onClick={clear}>
              {t('web.referrer_all')}
            </Button>
          </span>
        )}
      </form>
      {invalid && (
        <p className="danger small" role="alert">
          {t('web.referrals_filter_invalid_id')}
        </p>
      )}
      {find.isError && (
        <p className="danger small" role="alert">
          {messageFor(find.error)}
        </p>
      )}
      {find.isSuccess && find.data === null && (
        <p role="status" className="gl-none">
          {t('web.referrer_not_found')}
        </p>
      )}
    </Card>
  );
}
