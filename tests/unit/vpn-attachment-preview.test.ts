import { describe, expect, it, vi } from 'vitest';
import {
  customerVpnAttachmentPreviewRequestSchema,
  customerVpnAttachmentPreviewResponseSchema,
  type ActorContext,
  type ProviderHttpClient,
  type ProviderServiceTarget,
  type TenantContext,
} from '@nexa/contracts';
import { VpnAttachmentPreviewService } from '../../apps/api/src/modules/commerce/provisioning/application/vpn-attachment-preview.service';
import {
  ServiceRefreshService,
  type ServiceRefreshDeps,
} from '../../apps/api/src/modules/commerce/provisioning/application/service-refresh.service';
import { MarzbanAdapter } from '../../apps/api/src/modules/platform/providers/infrastructure/marzban.adapter';
import { RickpanelAdapter } from '../../apps/api/src/modules/platform/providers/infrastructure/rickpanel.adapter';

const customer = '01900000-0000-7000-8000-000000000001';
const product = '01900000-0000-7000-8000-000000000002';
const panel = '01900000-0000-4000-8000-000000000003';
const scope = {
  tenantId: '01900000-0000-7000-8000-000000000004',
  botInstanceId: null,
} as TenantContext;
const actor = {
  type: 'ADMIN',
  id: '01900000-0000-7000-8000-000000000005',
  label: 'synthetic',
  surface: 'WEB',
  correlationId: 'vpn-preview-test',
} as unknown as ActorContext;
const input = customerVpnAttachmentPreviewRequestSchema.parse({
  productId: product,
  panelId: panel,
  username: 'synthetic01',
});

function harness() {
  const deps = {
    guard: { check: vi.fn().mockResolvedValue(undefined) },
    customers: { findById: vi.fn().mockResolvedValue({ status: 'ACTIVE' }) },
    products: {
      findById: vi.fn().mockResolvedValue({
        status: 'ACTIVE',
        panelId: '01900000-0000-7000-8000-000000000006',
        specification: { durationDays: 30, trafficBytes: 100n, deviceLimit: 2 },
      }),
    },
    claimed: vi.fn().mockResolvedValue(false),
    account: {
      readExistingPanelAccount: vi.fn().mockResolvedValue({
        outcome: 'FOUND',
        panelRevision: '0'.repeat(64),
        status: 'DISABLED',
        usage: { usedBytes: 37n, totalBytes: 80n, expiresAt: new Date('2026-01-15T00:00:00Z') },
        secret: 'Synthetic data that must never travel',
      }),
    },
    clock: { now: () => new Date('2026-01-01T00:00:00Z') },
  };
  return { deps, service: new VpnAttachmentPreviewService(deps) };
}

describe('existing VPN attachment preview', () => {
  it('refuses disabled panels and providers without an exact read before touching credentials', async () => {
    const deps = {
      panels: {
        find: vi
          .fn()
          .mockResolvedValueOnce({ panel: { status: 'DISABLED' }, health: null })
          .mockResolvedValueOnce({
            panel: { status: 'ACTIVE', providerType: 'sanaei' },
            health: null,
          }),
        takeProbeBudget: vi.fn(),
      },
      credentials: { read: vi.fn() },
      adapters: vi.fn().mockReturnValue({ supports: () => true }),
      implementedProviderTypes: ['sanaei'],
      clock: { now: () => new Date() },
    } satisfies Pick<
      ServiceRefreshDeps,
      'panels' | 'credentials' | 'adapters' | 'implementedProviderTypes' | 'clock'
    >;
    const refresh = new ServiceRefreshService(deps as unknown as ServiceRefreshDeps);
    await expect(refresh.readExistingPanelAccount(scope, panel, 'synthetic01')).resolves.toEqual({
      outcome: 'UNAVAILABLE',
    });
    await expect(refresh.readExistingPanelAccount(scope, panel, 'synthetic01')).resolves.toEqual({
      outcome: 'UNSUPPORTED',
    });
    expect(deps.credentials.read).not.toHaveBeenCalled();
    expect(deps.panels.takeProbeBudget).not.toHaveBeenCalled();
  });

  it.each([new RickpanelAdapter(), new MarzbanAdapter()])(
    'reuses authenticated exact-name reads and rejects mismatched provider identity',
    async (adapter) => {
      const target = {
        baseUrl: 'https://synthetic.example',
        credentials: { shape: 'USERNAME_PASSWORD', username: 'operator', password: 'synthetic' },
        activation: {},
      } as ProviderServiceTarget;
      let username = 'Synthetic01';
      const send = vi.fn<ProviderHttpClient['send']>().mockImplementation(async (request) => ({
        ok: true,
        status: 200,
        headers: {},
        setCookie: [],
        bodyText: JSON.stringify(
          request.method === 'POST'
            ? { access_token: 'synthetic-token', token_type: 'bearer' }
            : {
                username,
                expire: 1_767_225_600,
                data_limit: 100,
                used_traffic: 20,
                status: 'active',
              },
        ),
      }));
      const http = { send };
      await expect(adapter.lookupExistingUser(target, http, 'Synthetic01')).resolves.toMatchObject({
        ok: true,
        found: true,
        accountStatus: 'ACTIVE',
        usage: { usedBytes: 20n, totalBytes: 100n },
      });
      expect(
        send.mock.calls.map(([request]) => [
          request.method,
          '/' + request.path.replace(/^\//u, ''),
        ]),
      ).toEqual([
        ['POST', '/api/admin/token'],
        ['GET', '/api/user/Synthetic01'],
      ]);
      username = 'Different01';
      await expect(adapter.lookupExistingUser(target, http, 'Synthetic01')).resolves.toMatchObject({
        ok: false,
        failure: 'MALFORMED_RESPONSE',
      });
    },
  );
  it('projects only actual usage, verified state and plan discrepancies in the authorized tenant', async () => {
    const { deps, service } = harness();
    const result = await service.preview(scope, actor, customer, input);
    expect(deps.guard.check.mock.calls.map((call) => call[2])).toEqual([
      'users.view',
      'services.edit',
      'catalog.view',
      'panels.view',
    ]);
    expect(deps.customers.findById).toHaveBeenCalledWith(scope, customer);
    expect(deps.products.findById).toHaveBeenCalledWith(scope, product);
    expect(deps.account.readExistingPanelAccount).toHaveBeenCalledWith(scope, panel, 'synthetic01');
    expect(customerVpnAttachmentPreviewResponseSchema.parse(result)).toEqual({
      outcome: 'FOUND',
      panelRevision: '0'.repeat(64),
      status: 'DISABLED',
      observedAt: '2026-01-01T00:00:00.000Z',
      usedBytes: '37',
      totalBytes: '80',
      remainingBytes: '43',
      trafficKnown: true,
      expiresAt: '2026-01-15T00:00:00.000Z',
      expiryKnown: true,
      planTrafficBytes: '100',
      planDurationDays: 30,
      differences: ['PANEL', 'TRAFFIC', 'EXPIRY', 'DEVICE_LIMIT_UNVERIFIED'],
    });
  });

  it('refuses denied permissions, bot scope, missing customer and already claimed accounts before the panel call', async () => {
    const { deps, service } = harness();
    deps.guard.check.mockRejectedValueOnce(new Error('synthetic denial'));
    await expect(service.preview(scope, actor, customer, { username: '../other' })).rejects.toThrow(
      'synthetic denial',
    );
    await expect(
      service.preview({ ...scope, botInstanceId: panel as never }, actor, customer, input),
    ).resolves.toEqual({ outcome: 'UNAVAILABLE' });
    deps.customers.findById.mockResolvedValueOnce(null);
    await expect(service.preview(scope, actor, customer, input)).resolves.toEqual({
      outcome: 'NOT_FOUND',
    });
    deps.claimed.mockResolvedValueOnce(true);
    await expect(service.preview(scope, actor, customer, input)).resolves.toEqual({
      outcome: 'UNAVAILABLE',
    });
    expect(deps.account.readExistingPanelAccount).not.toHaveBeenCalled();
  });

  it('distinguishes known unlimited data, omitted fields and a provider failure', async () => {
    const { deps, service } = harness();
    deps.account.readExistingPanelAccount.mockResolvedValueOnce({ outcome: 'NOT_FOUND' });
    deps.account.readExistingPanelAccount.mockResolvedValueOnce({ outcome: 'UNAVAILABLE' });
    const emptyAllowance = { usedBytes: 12n, totalBytes: null, expiresAt: null };
    deps.account.readExistingPanelAccount.mockResolvedValueOnce({
      outcome: 'FOUND',
      panelRevision: '0'.repeat(64),
      status: null,
      usage: { ...emptyAllowance, omittedAllowanceFields: ['totalBytes', 'expiresAt'] },
    });
    deps.account.readExistingPanelAccount.mockResolvedValueOnce({
      outcome: 'FOUND',
      panelRevision: '0'.repeat(64),
      status: null,
      usage: emptyAllowance,
    });
    await expect(service.preview(scope, actor, customer, input)).resolves.toEqual({
      outcome: 'NOT_FOUND',
    });
    await expect(service.preview(scope, actor, customer, input)).resolves.toEqual({
      outcome: 'UNAVAILABLE',
    });
    await expect(service.preview(scope, actor, customer, input)).resolves.toMatchObject({
      trafficKnown: false,
      expiryKnown: false,
      totalBytes: null,
      expiresAt: null,
    });
    await expect(service.preview(scope, actor, customer, input)).resolves.toMatchObject({
      trafficKnown: true,
      expiryKnown: true,
      totalBytes: null,
      expiresAt: null,
    });
    expect(
      customerVpnAttachmentPreviewRequestSchema.safeParse({ ...input, username: '../other' })
        .success,
    ).toBe(false);
  });
});
