import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_SUPPORT_AI_BUTTON_POLICY,
  SUPPORT_AI_BUTTONS,
  SUPPORT_AI_BUTTON_CATEGORIES,
  supportAiButtonPolicySchema,
  supportAiButtonVisible,
  type ResolvedSettingResponse,
  type SupportAiButtonCategory,
  type SupportAiButtonKey,
} from '@nexa/contracts';
import { CATALOGUE_FA } from '@nexa/i18n';
import { fetchSettings, saveSetting } from '../api/client';
import { t, type WebKey } from '../i18n/web.fa';
import {
  Banner,
  Button,
  Card,
  Disclosure,
  Input,
  StateSwitch,
  Switch,
  useUnsavedChanges,
} from '../ui/kit';
import { Drawer } from '../ui/overlays';
import { supportAiFault } from './support-ai';

const setting = 'support.ai.button_policy';
const keys = Object.keys(SUPPORT_AI_BUTTONS) as SupportAiButtonKey[];
const categories: Record<SupportAiButtonCategory, WebKey> = {
  services: 'web.sai_buttons_services',
  guides: 'web.sai_buttons_guides',
  payments: 'web.sai_buttons_payments',
  commerce: 'web.sai_buttons_commerce',
  support: 'web.sai_buttons_support',
  feedback: 'web.sai_buttons_feedback',
};

export function SupportAiButtonsCard({ mayEdit }: { mayEdit: boolean }) {
  const query = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const row = query.data?.settings.find((entry) => entry.key === setting);
  return (
    <Card title={t('web.sai_buttons_title')} hint={t('web.sai_buttons_hint')}>
      <StateSwitch query={query} isEmpty={row === undefined}>
        {row !== undefined && (
          <ButtonEditor key={row.version ?? 'default'} row={row} mayEdit={mayEdit} />
        )}
      </StateSwitch>
    </Card>
  );
}

function ButtonEditor({ row, mayEdit }: { row: ResolvedSettingResponse; mayEdit: boolean }) {
  const client = useQueryClient();
  const original = supportAiButtonPolicySchema.parse(row.value);
  const [policy, setPolicy] = useState(original);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<SupportAiButtonKey | null>(null);
  const dirty = JSON.stringify(original) !== JSON.stringify(policy);
  useUnsavedChanges(dirty);
  const save = useMutation({
    mutationFn: () =>
      saveSetting({
        key: setting,
        value: policy,
        expectedVersion: row.version,
        idempotencyKey: crypto.randomUUID(),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['settings'] }),
  });
  const disabled = !mayEdit || save.isPending;
  const label = (key: SupportAiButtonKey) => policy.buttons[key]?.label ?? CATALOGUE_FA[key];
  const visible = keys.filter((key) => supportAiButtonVisible(policy, key));
  return (
    <div className="stack">
      <label>{t('web.sai_buttons_visibility')}</label>
      <Switch
        label={t('web.sai_buttons_visibility')}
        checked={policy.visible}
        disabled={disabled}
        onChange={(value) => setPolicy({ ...policy, visible: value })}
      />
      <Input
        aria-label={t('web.sai_buttons_search')}
        placeholder={t('web.sai_buttons_search')}
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      {SUPPORT_AI_BUTTON_CATEGORIES.map((category) => {
        const members = keys.filter((key) => SUPPORT_AI_BUTTONS[key] === category);
        const shown = members.filter((key) => label(key).includes(search.trim()));
        if (shown.length === 0) return null;
        return (
          <Disclosure
            key={category}
            summary={`${t(categories[category])} (${members.filter((key) => visible.includes(key)).length}/${members.length})`}
          >
            <div className="stack">
              <Switch
                label={t(categories[category])}
                checked={policy.categories[category] !== false}
                disabled={disabled}
                onChange={(value) =>
                  setPolicy({ ...policy, categories: { ...policy.categories, [category]: value } })
                }
              />
              {shown.map((key) => (
                <div className="form-actions" key={key}>
                  <span>{label(key)}</span>
                  <Switch
                    label={label(key)}
                    checked={policy.buttons[key]?.visible !== false}
                    disabled={disabled}
                    onChange={(value) =>
                      setPolicy({
                        ...policy,
                        buttons: {
                          ...policy.buttons,
                          [key]: { visible: value, label: policy.buttons[key]?.label ?? null },
                        },
                      })
                    }
                  />
                  <Button size="sm" disabled={disabled} onClick={() => setEditing(key)}>
                    {t('web.sai_buttons_edit_label')}
                  </Button>
                </div>
              ))}
            </div>
          </Disclosure>
        );
      })}
      {editing !== null && (
        <Drawer open onClose={() => setEditing(null)} title={label(editing)}>
          <div className="stack">
            <label htmlFor="support-ai-button-label">{t('web.sai_buttons_edit_label')}</label>
            <Input
              id="support-ai-button-label"
              maxLength={64}
              placeholder={CATALOGUE_FA[editing]}
              value={policy.buttons[editing]?.label ?? ''}
              disabled={disabled}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setPolicy({
                  ...policy,
                  buttons: {
                    ...policy.buttons,
                    [editing]: {
                      visible: policy.buttons[editing]?.visible ?? true,
                      label: value || null,
                    },
                  },
                });
              }}
            />
            <Button
              disabled={disabled}
              onClick={() => {
                const buttons = { ...policy.buttons };
                delete buttons[editing];
                setPolicy({ ...policy, buttons });
              }}
            >
              {t('web.sai_buttons_reset')}
            </Button>
          </div>
        </Drawer>
      )}
      <Disclosure summary={t('web.sai_buttons_preview')}>
        <div className="form-actions">
          {visible.map((key) => (
            <Button key={key} disabled>
              {label(key)}
            </Button>
          ))}
        </div>
      </Disclosure>
      {mayEdit && (
        <div className="form-actions">
          <Button
            disabled={disabled || !dirty || !supportAiButtonPolicySchema.safeParse(policy).success}
            onClick={() => save.mutate()}
          >
            {t('web.save')}
          </Button>
          <Button disabled={disabled} onClick={() => setPolicy(DEFAULT_SUPPORT_AI_BUTTON_POLICY)}>
            {t('web.sai_buttons_reset')}
          </Button>
        </div>
      )}
      {save.isError && <Banner tone="danger">{supportAiFault(save.error)}</Banner>}
    </div>
  );
}
