import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  criticalPermissionChanges,
  dependentsOf,
  holdsCriticalPermission,
  IDENTITY_ERROR_CODES,
  isPermissionKey,
  OWNER_ROLE_KEY,
  PERMISSIONS,
  PERMISSION_KEYS,
  prerequisiteOf,
  roleKeySchema,
  withPrerequisites,
  type EffectivePermissionsResponse,
  type PermissionKey,
  type RiskLevel,
  type RoleView,
} from '@nexa/contracts';
import {
  ApiError,
  createRole,
  deleteRole,
  fetchAdmins,
  fetchEffectivePermissions,
  fetchManagedRoles,
  updateRole,
} from '../api/client';
import { formatTimestamp, formatNumber } from '../format';
import { t, type WebKey } from '../i18n/web.fa';
import { PERMISSION_LABELS, roleLabel } from '../rbac-labels';
import { useSubmissionKey } from '../submission-key';
import { Badge, Banner, Card, Drawer, Field, Ltr, Modal, StateSwitch, useToast } from '../ui/kit';
import { useConfirmedClose } from '../ui/unsaved';
import { PermissionCatalog } from '../ui/permission-catalog';
import { Icon } from '../ui/icons';
import { errorText } from '../error-text';
import { OverrideDialog, type OverrideTarget } from './permission-overrides';
import { ErrorRef } from '../ui/technical-details';

/**
 * System → Roles (Phase D3, program §18): the permission-management UI over the
 * EXISTING authorization model. Nothing here decides anything — the server checks who
 * may edit roles, keeps the owner role immutable, refuses an incoherent set or one the
 * actor could not grant, demands the typed key for a CRITICAL change, and refuses a
 * stale edit. This page makes those rules visible before the request, so an operator is
 * told why rather than refused.
 *
 * The matrix's dependency behaviour is the contract's (`PERMISSION_REQUIRES`): selecting
 * an action pulls in the read it needs; removing a read also removes the actions that
 * need it, and says so. The effective-permission preview is the SERVER's answer — the
 * same resolver the guard uses — never recomputed here.
 */

const RISK_OF = new Map<string, RiskLevel>(PERMISSIONS.map((one) => [one.key, one.riskLevel]));

function riskOf(key: string): RiskLevel {
  return RISK_OF.get(key) ?? 'LOW';
}

/*
 * `string` in, because what the server sends is a string — an effective set, an
 * override, a role read back. A catalogued key always has a label (`PERMISSION_LABELS` is
 * total over `PermissionKey`, a compile error otherwise); anything else is shown as the
 * raw key rather than dropped, so a stale row stays visible to the operator reading it.
 */
function labelOf(key: string): string {
  return isPermissionKey(key) ? t(PERMISSION_LABELS[key]) : key;
}

/** The server's refusal, in this page's words. */
/**
 * After any role write: the role list, the assignment picker's catalogue, every cached
 * effective-permission preview, and the shell's own session — whose permissions decide
 * what chrome this operator is drawn if the edit touched a role they hold
 * (Codex 4173474771).
 */
function afterRoleWrite(queries: ReturnType<typeof useQueryClient>): void {
  void queries.invalidateQueries({ queryKey: ['managed-roles'] });
  void queries.invalidateQueries({ queryKey: ['roles'] });
  void queries.invalidateQueries({ queryKey: ['effective-permissions'] });
  void queries.invalidateQueries({ queryKey: ['session'] });
}

function roleMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const known: Record<string, WebKey> = {
      [IDENTITY_ERROR_CODES.ROLE_KEY_TAKEN]: 'web.rbac_error_key_taken',
      [IDENTITY_ERROR_CODES.ROLE_IMMUTABLE]: 'web.rbac_error_immutable',
      [IDENTITY_ERROR_CODES.ROLE_IN_USE]: 'web.rbac_error_in_use',
      [IDENTITY_ERROR_CODES.ROLE_PERMISSIONS_INCOHERENT]: 'web.rbac_error_incoherent',
      [IDENTITY_ERROR_CODES.ROLE_UNKNOWN_PERMISSION]: 'web.rbac_error_unknown',
      [IDENTITY_ERROR_CODES.ROLE_VERSION_CONFLICT]: 'web.rbac_error_version',
      [IDENTITY_ERROR_CODES.ROLE_CONFIRMATION_REQUIRED]: 'web.rbac_error_confirmation',
      [IDENTITY_ERROR_CODES.ADMIN_PRIVILEGE_ESCALATION]: 'web.admin_privilege_escalation',
    };
    const key = known[error.code];
    return key === undefined ? errorText(error) : t(key);
  }
  return errorText(error);
}

type Editing =
  | { readonly mode: 'create' }
  | { readonly mode: 'edit'; readonly role: RoleView }
  | { readonly mode: 'clone'; readonly role: RoleView };

export function RolesSection({ denied, mayEdit }: { denied: boolean; mayEdit: boolean }) {
  const roles = useQuery({
    queryKey: ['managed-roles'],
    queryFn: fetchManagedRoles,
    enabled: !denied,
  });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<RoleView | null>(null);
  /*
   * Demo parity: the roles card switches between its list of roles («فهرست») and the
   * catalogue compared across roles («جدول مقایسه»), in its own header — instead of a
   * second card under it. The catalogue keeps its own list view and search.
   */
  const [view, setView] = useState<'roles' | 'compare'>('roles');
  const list = roles.data?.roles ?? [];

  return (
    <div className="stack rbac">
      <Card
        title={t('web.rbac_roles_title')}
        hint={t('web.rbac_roles_hint')}
        actions={
          denied ? undefined : (
            <span className="rbac-head-actions">
              {list.length > 0 && (
                <span className="btn-group segmented" role="group">
                  <button
                    type="button"
                    className="btn sm"
                    aria-pressed={view === 'roles'}
                    onClick={() => setView('roles')}
                  >
                    {t('web.pc_view_list')}
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    aria-pressed={view === 'compare'}
                    onClick={() => setView('compare')}
                  >
                    {t('web.pc_view_matrix')}
                  </button>
                </span>
              )}
              {mayEdit && (
                <button
                  type="button"
                  className="btn primary sm"
                  onClick={() => setEditing({ mode: 'create' })}
                >
                  <Icon name="plus" />
                  {t('web.rbac_new_role')}
                </button>
              )}
            </span>
          )
        }
      >
        <StateSwitch query={roles} denied={denied} isEmpty={list.length === 0}>
          {view === 'compare' ? (
            // W1.7: the whole catalogue, one column per role in «جدول مقایسه».
            <div role="region" aria-label={t('web.rbac_catalog_title')}>
              <p className="muted small">{t('web.rbac_catalog_hint')}</p>
              <PermissionCatalog
                keys={PERMISSION_KEYS}
                mode="view"
                idPrefix="rbac-catalog"
                initialView="matrix"
                matrix={list.map((role) => ({
                  key: role.key,
                  label: roleLabel(role.key, role.name),
                  has: (permission: string) => role.permissions.includes(permission),
                }))}
              />
            </div>
          ) : (
            <ul className="rbac-roles">
              {list.map((role) => (
                <RoleRow
                  key={role.key}
                  role={role}
                  mayEdit={mayEdit}
                  onEdit={() => setEditing({ mode: 'edit', role })}
                  onClone={() => setEditing({ mode: 'clone', role })}
                  onDelete={() => setDeleting(role)}
                />
              ))}
            </ul>
          )}
        </StateSwitch>
      </Card>

      {!denied && <EffectivePreview mayEdit={mayEdit} />}

      {editing !== null && (
        <RoleEditor editing={editing} existing={list} onClose={() => setEditing(null)} />
      )}
      {deleting !== null && <DeleteRoleDialog role={deleting} onClose={() => setDeleting(null)} />}
    </div>
  );
}

function RoleRow({
  role,
  mayEdit,
  onEdit,
  onClone,
  onDelete,
}: {
  role: RoleView;
  mayEdit: boolean;
  onEdit: () => void;
  onClone: () => void;
  onDelete: () => void;
}) {
  const critical = role.permissions.filter((key) => riskOf(key) === 'CRITICAL').length;
  return (
    <li className="rbac-role">
      <div className="row-inline">
        <strong>{roleLabel(role.key, role.name)}</strong>
        <Ltr>{role.key}</Ltr>
        {role.immutable ? (
          <Badge tone="violet">{t('web.rbac_immutable')}</Badge>
        ) : role.isSystem ? (
          <Badge tone="info">{t('web.rbac_system')}</Badge>
        ) : (
          <Badge tone="neutral">{t('web.rbac_custom')}</Badge>
        )}
      </div>
      <div className="muted small">
        {t('web.rbac_permission_count').replace('{count}', formatNumber(role.permissions.length))}
        {critical > 0 && (
          <>
            {' · '}
            <span className="danger">
              {t('web.rbac_critical_count').replace('{count}', formatNumber(critical))}
            </span>
          </>
        )}
      </div>
      <div className="muted small">
        {t('web.rbac_holders')}:{' '}
        {role.assignedAdmins.length === 0
          ? t('web.rbac_no_holders')
          : role.assignedAdmins.map((admin) => admin.displayName).join(t('web.list_separator'))}
      </div>
      {mayEdit && (
        <div className="btn-group">
          {!role.immutable && (
            <button type="button" className="btn sm" onClick={onEdit}>
              <Icon name="edit" />
              {t('web.rbac_edit')}
            </button>
          )}
          <button type="button" className="btn ghost sm" onClick={onClone}>
            <Icon name="copy" />
            {t('web.rbac_clone')}
          </button>
          {!role.isSystem && (
            <button
              type="button"
              className="btn danger sm"
              disabled={role.assignedAdmins.length > 0}
              title={role.assignedAdmins.length > 0 ? t('web.rbac_error_in_use') : undefined}
              onClick={onDelete}
            >
              <Icon name="trash" />
              {t('web.rbac_delete')}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * The permission matrix: one group per domain, searchable, every risk visible. Selecting
 * an action adds the read it needs; removing a read removes the actions that need it,
 * and the editor says which.
 */
function PermissionMatrix({
  selected,
  onChange,
  onNotice,
}: {
  selected: readonly PermissionKey[];
  onChange: (next: PermissionKey[]) => void;
  onNotice: (notice: string | null) => void;
}) {
  /*
   * The page's rules, unchanged; the catalogue only draws. Selecting an action pulls in
   * the read it needs; removing a read removes the actions that need it; both are said.
   */
  const toggleMany = (keys: readonly PermissionKey[], on: boolean) => {
    const named = keys.map(labelOf).join(t('web.list_separator'));
    if (on) {
      const next = withPrerequisites([...selected, ...keys]);
      const pulled = next.filter((one) => !selected.includes(one) && !keys.includes(one));
      onNotice(
        pulled.length === 0
          ? null
          : t('web.rbac_pulled_prerequisite')
              .replace('{permission}', named)
              .replace('{requires}', pulled.map(labelOf).join(t('web.list_separator'))),
      );
      onChange(next);
      return;
    }
    const dependents = [...new Set(keys.flatMap((key) => dependentsOf(key)))].filter(
      (one) => selected.includes(one) && !keys.includes(one),
    );
    onNotice(
      dependents.length === 0
        ? null
        : t('web.rbac_removed_dependents')
            .replace('{permission}', named)
            .replace('{dependents}', dependents.map(labelOf).join(t('web.list_separator'))),
    );
    onChange(selected.filter((one) => !keys.includes(one) && !dependents.includes(one)));
  };

  return (
    <PermissionCatalog
      keys={PERMISSION_KEYS}
      mode="edit"
      selected={new Set(selected)}
      onToggle={(key, on) => {
        if (isPermissionKey(key)) toggleMany([key], on);
      }}
      onToggleMany={(keys, on) => toggleMany(keys.filter(isPermissionKey), on)}
    />
  );
}

function RoleEditor({
  editing,
  existing,
  onClose,
}: {
  editing: Editing;
  existing: readonly RoleView[];
  onClose: () => void;
}) {
  const notify = useToast();
  const queries = useQueryClient();
  const submission = useSubmissionKey();
  const source = editing.mode === 'create' ? null : editing.role;
  const [key, setKey] = useState(
    editing.mode === 'edit'
      ? editing.role.key
      : editing.mode === 'clone'
        ? `${editing.role.key}_copy`
        : '',
  );
  const [name, setName] = useState(
    editing.mode === 'edit'
      ? editing.role.name
      : editing.mode === 'clone'
        ? `${editing.role.name} ${t('web.rbac_copy_suffix')}`
        : '',
  );
  const [permissions, setPermissions] = useState<PermissionKey[]>(
    // The wire carries strings. The server reads only catalogued keys back, and the editor
    // can only hold keys it can draw a row for; a key it cannot name would be refused on
    // save as `ROLE_UNKNOWN_PERMISSION` anyway.
    source === null ? [] : source.permissions.filter(isPermissionKey),
  );
  const [reason, setReason] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const before = editing.mode === 'edit' ? editing.role.permissions : [];
  const critical = useMemo(
    () => criticalPermissionChanges(before, permissions),
    [before, permissions],
  );
  const keyValid = editing.mode === 'edit' || roleKeySchema.safeParse(key).success;
  const keyTaken = editing.mode !== 'edit' && existing.some((role) => role.key === key);
  const confirmed = critical.length === 0 || confirmation.trim() === key;
  const dirty =
    editing.mode !== 'edit' ||
    name !== editing.role.name ||
    permissions.join(',') !== [...editing.role.permissions].sort().join(',');

  const save = useMutation({
    retry: false,
    mutationFn: () => {
      const body = {
        name: name.trim(),
        permissions: [...permissions].sort(),
        reason: reason.trim(),
        ...(critical.length > 0 ? { confirmation: confirmation.trim() } : {}),
      };
      if (editing.mode === 'edit') {
        // The version the edit was MADE FROM, never re-read: a stale edit is refused.
        const payload = { ...body, key, expectedVersion: editing.role.version };
        return updateRole({ ...payload, idempotencyKey: submission.current(payload) });
      }
      const payload = {
        ...body,
        key,
        ...(editing.mode === 'clone' ? { clonedFrom: editing.role.key } : {}),
      };
      return createRole({ ...payload, idempotencyKey: submission.current(payload) });
    },
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.rbac_saved') });
      afterRoleWrite(queries);
      onClose();
    },
    onError: (error: unknown) => {
      submission.settleOn(error);
      // A stale version (Codex 4173474772): the open copy is out of date, so the list is
      // re-read — the operator re-opens the CURRENT role instead of retrying the old one.
      if (error instanceof ApiError && error.code === IDENTITY_ERROR_CODES.ROLE_VERSION_CONFLICT) {
        void queries.invalidateQueries({ queryKey: ['managed-roles'] });
      }
    },
  });

  const { requestClose, dialog } = useConfirmedClose(dirty && !save.isSuccess, onClose);
  const title =
    editing.mode === 'create'
      ? t('web.rbac_new_role')
      : editing.mode === 'clone'
        ? t('web.rbac_clone_title').replace('{role}', editing.role.name)
        : t('web.rbac_edit_title').replace('{role}', editing.role.name);

  return (
    <>
      <Drawer open onClose={requestClose} wide title={title}>
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          {editing.mode === 'edit' && editing.role.isSystem && (
            <Banner tone="info">{t('web.rbac_system_edit_hint')}</Banner>
          )}
          <Field
            label={t('web.rbac_key')}
            hint={t('web.rbac_key_hint')}
            htmlFor="rbac-key"
            {...(keyTaken ? { error: t('web.rbac_error_key_taken') } : {})}
          >
            <input
              id="rbac-key"
              className="input"
              dir="ltr"
              value={key}
              disabled={editing.mode === 'edit'}
              onChange={(event) => setKey(event.target.value)}
            />
          </Field>
          <Field label={t('web.rbac_name')} htmlFor="rbac-name">
            <input
              id="rbac-name"
              className="input"
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>

          <PermissionMatrix selected={permissions} onChange={setPermissions} onNotice={setNotice} />
          {notice !== null && <Banner tone="warn">{notice}</Banner>}

          {critical.length > 0 && (
            <div className="inset danger-zone stack">
              <strong>{t('web.rbac_critical_title')}</strong>
              <ul className="small">
                {critical.map((one) => (
                  <li key={one}>
                    {labelOf(one)} <Ltr>{one}</Ltr>
                  </li>
                ))}
              </ul>
              <Field
                label={t('web.rbac_confirm_label').replace('{key}', key)}
                htmlFor="rbac-confirm"
              >
                <input
                  id="rbac-confirm"
                  className="input"
                  dir="ltr"
                  autoComplete="off"
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                />
              </Field>
            </div>
          )}

          <Field
            label={t('web.admin_reason_label')}
            hint={t('web.admin_reason_hint')}
            htmlFor="rbac-reason"
          >
            <input
              id="rbac-reason"
              className="input"
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          {save.isError && (
            <Banner tone="danger">
              {roleMessage(save.error)}
              <ErrorRef error={save.error} />
            </Banner>
          )}
          <div className="btn-group">
            <button
              type="submit"
              className="btn primary"
              disabled={
                save.isPending ||
                !keyValid ||
                keyTaken ||
                name.trim() === '' ||
                reason.trim() === '' ||
                !confirmed ||
                !dirty
              }
            >
              {t('web.rbac_save')}
            </button>
            <button type="button" className="btn ghost" onClick={requestClose}>
              {t('web.account_cancel')}
            </button>
          </div>
        </form>
      </Drawer>
      {dialog}
    </>
  );
}

function DeleteRoleDialog({ role, onClose }: { role: RoleView; onClose: () => void }) {
  const queries = useQueryClient();
  const notify = useToast();
  const submission = useSubmissionKey();
  const [reason, setReason] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const critical = holdsCriticalPermission(role.permissions);
  const remove = useMutation({
    retry: false,
    mutationFn: () => {
      const payload = {
        key: role.key,
        expectedVersion: role.version,
        reason: reason.trim(),
        confirmation: confirmation.trim(),
      };
      return deleteRole({ ...payload, idempotencyKey: submission.current(payload) });
    },
    onSuccess: () => {
      submission.settle();
      notify({ tone: 'ok', message: t('web.rbac_deleted') });
      afterRoleWrite(queries);
      onClose();
    },
    onError: (error: unknown) => {
      submission.settleOn(error);
      // A stale version (Codex 4173474772): the open copy is out of date, so the list is
      // re-read — the operator re-opens the CURRENT role instead of retrying the old one.
      if (error instanceof ApiError && error.code === IDENTITY_ERROR_CODES.ROLE_VERSION_CONFLICT) {
        void queries.invalidateQueries({ queryKey: ['managed-roles'] });
      }
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      danger
      title={t('web.rbac_delete_title').replace('{role}', role.name)}
    >
      <div className="stack">
        <p>{t('web.rbac_delete_question')}</p>
        {critical && <Banner tone="warn">{t('web.rbac_delete_critical')}</Banner>}
        <Field
          label={t('web.rbac_confirm_label').replace('{key}', role.key)}
          htmlFor="rbac-delete-confirm"
        >
          <input
            id="rbac-delete-confirm"
            className="input"
            dir="ltr"
            autoComplete="off"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
          />
        </Field>
        <Field label={t('web.admin_reason_label')} htmlFor="rbac-delete-reason">
          <input
            id="rbac-delete-reason"
            className="input"
            value={reason}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
        {remove.isError && (
          <Banner tone="danger">
            {roleMessage(remove.error)}
            <ErrorRef error={remove.error} />
          </Banner>
        )}
        <div className="btn-group">
          <button
            type="button"
            className="btn danger"
            disabled={remove.isPending || reason.trim() === '' || confirmation.trim() !== role.key}
            onClick={() => remove.mutate()}
          >
            {t('web.rbac_delete')}
          </button>
          <button type="button" className="btn ghost" onClick={onClose}>
            {t('web.account_cancel')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * One administrator's effective permissions, as the SERVER resolves them — and why a
 * permission their roles grant is missing: a DENY override, a read the action needs, or
 * an account that is disabled.
 */
function EffectivePreview({ mayEdit }: { mayEdit: boolean }) {
  const admins = useQuery({ queryKey: ['admins'], queryFn: fetchAdmins });
  const [adminId, setAdminId] = useState('');
  const preview = useQuery({
    queryKey: ['effective-permissions', adminId],
    queryFn: () => fetchEffectivePermissions(adminId),
    enabled: adminId !== '',
  });
  const target = admins.data?.admins.find((admin) => admin.id === adminId);
  return (
    <Card title={t('web.rbac_preview_title')} hint={t('web.rbac_preview_hint')}>
      <Field label={t('web.rbac_preview_admin')} htmlFor="rbac-preview-admin">
        <select
          id="rbac-preview-admin"
          className="input"
          value={adminId}
          onChange={(event) => setAdminId(event.target.value)}
        >
          <option value="">{t('web.rbac_preview_choose')}</option>
          {(admins.data?.admins ?? []).map((admin) => (
            <option key={admin.id} value={admin.id}>
              {admin.displayName} ({admin.username})
            </option>
          ))}
        </select>
      </Field>
      {adminId !== '' && (
        <StateSwitch query={preview}>
          {preview.data !== undefined && (
            <EffectiveList data={preview.data} target={mayEdit ? (target ?? null) : null} />
          )}
        </StateSwitch>
      )}
    </Card>
  );
}

function EffectiveList({
  data,
  target,
}: {
  data: EffectivePermissionsResponse;
  /** Set when this operator may change the administrator's exceptions. */
  target: OverrideTarget | null;
}) {
  // `undefined`: closed; null: adding; a key: removing that one.
  const [changing, setChanging] = useState<string | null | undefined>(undefined);
  // An owner takes no exception (the server refuses it), so none is offered.
  const editable = target !== null && !data.roles.some((role) => role.key === OWNER_ROLE_KEY);
  const effective = new Set(data.effective);
  const denied = new Set(
    data.overrides
      .filter((one) => one.active && one.effect === 'DENY')
      .map((one) => one.permissionKey),
  );
  const granted = new Set(
    data.overrides
      .filter((one) => one.active && one.effect === 'GRANT')
      .map((one) => one.permissionKey),
  );
  const candidates = [...new Set([...data.rolePermissions, ...granted])].sort();
  const missing = candidates.filter((key) => !effective.has(key));
  const why = (key: string): string => {
    if (!data.active) return t('web.rbac_why_disabled');
    if (denied.has(key)) return t('web.rbac_why_denied');
    const requires = prerequisiteOf(key);
    if (requires !== null && !effective.has(requires)) {
      return t('web.rbac_why_requires').replace('{requires}', labelOf(requires));
    }
    return t('web.rbac_why_other');
  };
  return (
    <div className="stack">
      {!data.active && <Banner tone="warn">{t('web.rbac_preview_disabled')}</Banner>}
      <div className="muted small">
        {t('web.rbac_preview_roles')}:{' '}
        {data.roles.map((role) => roleLabel(role.key, role.name)).join(t('web.list_separator')) ||
          '—'}
        {' · '}
        {t('web.rbac_permission_count').replace('{count}', formatNumber(data.effective.length))}
      </div>
      <PermissionCatalog
        keys={data.effective}
        mode="view"
        idPrefix="rbac-effective"
        badgeFor={(key) =>
          granted.has(key) && !data.rolePermissions.includes(key) ? (
            <Badge tone="teal">{t('web.rbac_via_grant')}</Badge>
          ) : null
        }
      />
      {editable && (
        <div className="btn-group">
          <button type="button" className="btn sm" onClick={() => setChanging(null)}>
            {t('web.rbac_override_add')}
          </button>
        </div>
      )}
      {target !== null && changing !== undefined && (
        <OverrideDialog
          target={target}
          removing={changing}
          onClose={() => setChanging(undefined)}
          messageOf={roleMessage}
        />
      )}
      {data.overrides.length > 0 && (
        <div className="inset stack">
          {/* Every override the server returned, as returned (Codex 4173474768): an
              expired one, and a DENY on a permission no role grants, are still facts. */}
          <strong>{t('web.rbac_overrides_title')}</strong>
          <ul className="small rbac-overrides">
            {data.overrides.map((one) => (
              <li key={`${one.effect}:${one.permissionKey}`}>
                <Badge tone={one.effect === 'DENY' ? 'danger' : 'teal'}>
                  {one.effect === 'DENY'
                    ? t('web.rbac_override_deny')
                    : t('web.rbac_override_grant')}
                </Badge>{' '}
                {labelOf(one.permissionKey)} <Ltr>{one.permissionKey}</Ltr>
                {!one.active && <Badge tone="neutral">{t('web.rbac_override_expired')}</Badge>}
                {editable && isPermissionKey(one.permissionKey) && (
                  <button
                    type="button"
                    className="btn ghost sm"
                    aria-label={`${t('web.rbac_override_remove')}: ${labelOf(one.permissionKey)}`}
                    onClick={() => setChanging(one.permissionKey)}
                  >
                    {t('web.rbac_override_remove')}
                  </button>
                )}
                <div className="muted">
                  {t('web.rbac_override_reason')}: {one.reason}
                  {' · '}
                  {one.expiresAt === null
                    ? t('web.rbac_override_no_expiry')
                    : `${t('web.rbac_override_expires')}: ${formatTimestamp(one.expiresAt)}`}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {missing.length > 0 && (
        <div className="inset stack">
          <strong>{t('web.rbac_preview_missing')}</strong>
          <ul className="small">
            {missing.map((key) => (
              <li key={key}>
                {labelOf(key)} — <span className="muted">{why(key)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
