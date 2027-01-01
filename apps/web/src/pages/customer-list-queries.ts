import {
  customerListOrder,
  type CustomerPurchaseFilter,
  type CustomerSort,
  type CustomerStatus,
} from '@nexa/contracts';
import { fetchCustomers, fetchCustomerTagCatalogue } from '../api/client';
import { NAV_PREFETCH_FRESH_MS, type PageQuery } from '../nav-prefetch';
import { LIST_PAGE_SIZE } from '../ui/kit';

/** The tenant's tag catalogue, built in one place for the list, the 360 and the prefetch. */
export function tagCatalogueQuery(): PageQuery<
  Awaited<ReturnType<typeof fetchCustomerTagCatalogue>>
> {
  return {
    queryKey: ['customer-tag-catalogue'],
    queryFn: fetchCustomerTagCatalogue,
    staleTime: NAV_PREFETCH_FRESH_MS,
  };
}

/**
 * The list's query, built in ONE place for the page and for the sidebar's prefetch
 * (`nav-prefetch.ts`), so a prefetched first page is the very entry the page reads.
 */
export function customersQuery(input: {
  readonly appliedSearch: string;
  readonly appliedStatus: CustomerStatus | null;
  readonly sort?: CustomerSort;
  readonly appliedTag: string | null;
  readonly purchaseFilter?: CustomerPurchaseFilter;
  /** The search is SENT only for an actor holding `users.search`; see the page. */
  readonly searching: boolean;
  readonly cursor: string | undefined;
}): PageQuery<Awaited<ReturnType<typeof fetchCustomers>>> {
  const { appliedSearch, appliedStatus, appliedTag, searching, cursor, sort, purchaseFilter } =
    input;
  // Joined on `|`, which a status literal cannot contain; the search text is LAST, so
  // whatever it contains, no two (status, tag, search) triples produce the same signature.
  const order = customerListOrder(appliedStatus, sort);
  const searchSignature = [
    order,
    appliedStatus ?? '',
    appliedTag ?? '',
    searching ? appliedSearch : '',
  ].join('|');
  return {
    // The search is part of the key. Sharing one key across filters would serve
    // the previous result under the new heading for a frame, which is the sort
    // of thing an operator acts on before it corrects itself.
    queryKey: [
      'customers',
      searchSignature,
      cursor ?? null,
      ...(purchaseFilter === undefined ? [] : [purchaseFilter]),
    ],
    queryFn: (context) =>
      fetchCustomers(
        {
          limit: LIST_PAGE_SIZE,
          ...(purchaseFilter === undefined ? {} : { purchaseFilter }),
          ...(sort === undefined ? {} : { sort }),
          ...(cursor === undefined ? {} : { cursor }),
          // Only for an actor holding `users.search`: the server charges it for `q`, and a
          // search left in the URL by somebody else must not turn the list into a 403.
          ...(searching ? { q: appliedSearch } : {}),
          ...(appliedStatus === null ? {} : { status: appliedStatus }),
          ...(appliedTag === null ? {} : { tag: appliedTag }),
        },
        context?.signal,
      ),
    staleTime: NAV_PREFETCH_FRESH_MS,
  };
}

/** What `/users` asks on arrival from the sidebar: no filter, no search, the first page. */
export function customersFirstScreen(): readonly PageQuery[] {
  return [
    customersQuery({
      appliedSearch: '',
      appliedStatus: null,
      appliedTag: null,
      searching: false,
      cursor: undefined,
    }),
    tagCatalogueQuery(),
  ];
}
