import {
  isSendableProviderUsername,
  type Clock,
  type ServiceDeliveryChoice,
  type TenantContext,
} from '@nexa/contracts';
import {
  sameSubscription,
  type RickpanelSupportAdapter,
} from '../../../platform/providers/infrastructure/rickpanel-support.adapter.js';
import type { DrizzleRickpanelSupportRepository } from '../infrastructure/drizzle-rickpanel-support.repository.js';
import type { RickpanelConnector } from './rickpanel-connector.js';

export type WordsReveal =
  | { readonly outcome: 'SHOWN'; readonly phrase: string }
  /** `linkAllowed`: the store also hands this customer the ordinary link. */
  | { readonly outcome: 'UNAVAILABLE'; readonly linkAllowed: boolean }
  | { readonly outcome: 'NOT_OFFERED' };

const REVEALABLE = ['ACTIVE', 'EXPIRED'];
/** One customer may ask for the same service's words this often. */
const PER_SERVICE_MS = 5_000;

/**
 * The ten connection words of one customer's own service, read from the panel at the moment
 * they are asked for. Nothing here stores, logs, caches or audits them: a changed link makes
 * the old words useless, and a copy kept anywhere would outlive that.
 */
export class RickpanelWordsService {
  private readonly asked = new Map<string, number>();

  constructor(
    private readonly deps: {
      readonly repository: DrizzleRickpanelSupportRepository;
      readonly connector: RickpanelConnector;
      readonly adapter: RickpanelSupportAdapter;
      readonly clock: Clock;
    },
  ) {}

  async choice(
    scope: TenantContext,
    panelId: string,
    tx?: unknown,
  ): Promise<ServiceDeliveryChoice> {
    const config = await this.deps.repository.config(scope, panelId, tx);
    return config?.wordsEnabled === true
      ? (config.deliveryChoice as ServiceDeliveryChoice)
      : 'LINK';
  }

  async offered(
    scope: TenantContext,
    service: { readonly panelId: string; readonly state: string },
  ): Promise<boolean> {
    return (
      REVEALABLE.includes(service.state) && (await this.choice(scope, service.panelId)) !== 'LINK'
    );
  }

  async reveal(
    scope: TenantContext,
    input: { readonly customerId: string; readonly serviceId: string },
  ): Promise<WordsReveal> {
    const service = await this.deps.repository.service(scope, input.serviceId);
    if (
      service === null ||
      service.customerId !== input.customerId ||
      !(await this.offered(scope, service))
    )
      return { outcome: 'NOT_OFFERED' };
    const linkAllowed = (await this.choice(scope, service.panelId)) === 'BOTH';
    const unavailable = { outcome: 'UNAVAILABLE', linkAllowed } as const;
    const now = this.deps.clock.now().getTime();
    if ((this.asked.get(service.id) ?? 0) > now - PER_SERVICE_MS) return unavailable;
    if (this.asked.size > 5_000) this.asked.clear();
    this.asked.set(service.id, now);
    if (!isSendableProviderUsername(service.username)) return unavailable;
    const connection = await this.deps.connector.connect(scope, service.panelId);
    if (connection === null || !(await this.deps.connector.admit(scope, false))) return unavailable;
    const account = await this.deps.adapter.account(connection, service.username);
    // The same name can belong to another account now. Only the link's own token says.
    if (!account.ok || !sameSubscription(account.value, service.subscriptionUrl))
      return unavailable;
    const phrase = await this.deps.adapter.phrase(connection, service.username);
    if (!phrase.ok) return unavailable;
    // A link changed while the panel was answering belongs to other words.
    const after = await this.deps.repository.service(scope, service.id);
    return after?.customerId === input.customerId &&
      after.subscriptionUrl === service.subscriptionUrl
      ? { outcome: 'SHOWN', phrase: phrase.value }
      : unavailable;
  }
}
