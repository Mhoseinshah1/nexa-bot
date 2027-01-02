import type { Clock, TenantContext, UnitOfWork } from '@nexa/contracts';
import type { SafeHttpClient } from '../../../../infrastructure/net/safe-http.js';
import type { TransactionScope } from '../../../../infrastructure/persistence/unit-of-work.js';
import { panelClient } from '../../../platform/panels/application/panel-http.js';
import type {
  PanelCredentialStore,
  PanelRepository,
  ProbeBudget,
} from '../../../platform/panels/application/ports.js';
import {
  panelAuthenticationScope,
  toProviderCredentials,
} from '../../../platform/panels/application/probe-core.js';
import type { RickpanelConnection } from '../../../platform/providers/infrastructure/rickpanel-support.adapter.js';

/**
 * The one way this module reaches a panel: an active RickPanel of this store, its configured
 * origin, its own credentials and the shared panel budget. Background reads keep a reserve,
 * so synchronising a desk never takes the calls a purchase needs.
 */
export class RickpanelConnector {
  constructor(
    private readonly deps: {
      readonly panels: Pick<PanelRepository, 'find' | 'takeProbeBudget'>;
      readonly credentials: Pick<PanelCredentialStore, 'read'>;
      readonly http: SafeHttpClient;
      readonly budget: ProbeBudget;
      readonly backgroundReserve: number;
      readonly uow: UnitOfWork<TransactionScope>;
      readonly clock: Clock;
    },
  ) {}

  async connect(scope: TenantContext, panelId: string): Promise<RickpanelConnection | null> {
    const view = await this.deps.panels.find(scope, panelId);
    if (
      view === null ||
      view.panel.providerType !== 'rickpanel' ||
      view.panel.status !== 'ACTIVE' ||
      view.panel.archivedAt !== null
    )
      return null;
    const credentials = toProviderCredentials(
      await this.deps.credentials.read(scope, view.panel.id, view.panel.baseUrl),
      'USERNAME_PASSWORD',
    );
    if (credentials === null) return null;
    return {
      target: {
        baseUrl: view.panel.baseUrl,
        credentials,
        ...panelAuthenticationScope(scope, view),
      },
      http: panelClient(this.deps.http, view.panel, scope.tenantId),
    };
  }

  /** One call's share of the budget. False means later, never "the panel said no". */
  async admit(scope: TenantContext, background: boolean): Promise<boolean> {
    const taken = await this.deps.uow.run(scope, (tx) =>
      this.deps.panels.takeProbeBudget(
        scope,
        this.deps.budget,
        this.deps.clock.now(),
        tx,
        background ? this.deps.backgroundReserve : 0,
      ),
    );
    return taken.permitted;
  }
}
