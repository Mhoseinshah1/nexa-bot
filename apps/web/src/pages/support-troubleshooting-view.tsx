import type {
  SupportTroubleshootingAccount,
  SupportTroubleshootingOperatorView,
} from '@nexa/contracts';
import { formatTimestamp } from '../format';
import { t } from '../i18n/web.fa';
import { Card } from '../ui/kit';

const platforms = {
  WINDOWS: 'web.client_apps_platform_windows',
  MACOS: 'web.client_apps_platform_macos',
  LINUX: 'web.client_apps_platform_linux',
  ANDROID: 'web.client_apps_platform_android',
  IOS: 'web.client_apps_platform_ios',
} as const;

const symptoms = {
  NO_CONNECT: 'web.sai_trouble_no_connect',
  NO_TRAFFIC: 'web.sai_trouble_no_traffic',
  ONE_DESTINATION: 'web.sai_trouble_one_destination',
  SLOW: 'web.sai_trouble_slow',
  DISCONNECTS: 'web.sai_trouble_disconnects',
  IMPORT_FAILED: 'web.sai_trouble_import_failed',
  APP_ERROR: 'web.sai_trouble_app_error',
  ACCOUNT: 'web.sai_trouble_account',
} as const;

const networks = {
  CELLULAR: 'web.sai_trouble_cellular',
  WIFI: 'web.sai_trouble_wifi',
  WIRED: 'web.sai_trouble_wired',
} as const;

const results = {
  FAILED: 'web.sai_trouble_failed',
  WORKED: 'web.sai_trouble_worked',
  UNKNOWN: 'web.sai_trouble_unknown',
} as const;

const nextChecks = {
  ACCOUNT: 'web.sai_trouble_next_account',
  CHOOSE_SERVICE: 'web.sai_trouble_next_service',
  PLATFORM: 'web.sai_trouble_next_platform',
  APP: 'web.sai_trouble_next_app',
  SYMPTOM: 'web.sai_trouble_next_symptom',
  ERROR_TEXT: 'web.sai_trouble_next_error',
} as const;

const accountStatuses = {
  CURRENT_ACCOUNT: 'web.sai_trouble_account_current',
  UNKNOWN_USAGE: 'web.sai_trouble_account_usage_unknown',
  MISSING_ON_PANEL: 'web.sai_trouble_account_missing',
  EXPIRED: 'web.sai_trouble_account_expired',
  EXHAUSTED: 'web.sai_trouble_account_exhausted',
  SUSPENDED: 'web.sai_trouble_account_suspended',
  PENDING: 'web.sai_trouble_account_pending',
  UNRECONCILED: 'web.sai_trouble_account_unreconciled',
  TERMINATED: 'web.sai_trouble_account_terminated',
} as const;

export function SupportTroubleshootingView({
  evidence,
  account,
}: {
  evidence: SupportTroubleshootingOperatorView;
  account?: SupportTroubleshootingAccount | undefined;
}) {
  const { nextCheck: next } = evidence;
  const values = [
    evidence.platform === undefined ? undefined : t(platforms[evidence.platform]),
    evidence.app,
    evidence.network === undefined ? undefined : t(networks[evidence.network]),
    evidence.symptom === undefined ? undefined : t(symptoms[evidence.symptom]),
  ].filter((value) => value !== undefined);
  if (
    values.length === 0 &&
    evidence.steps.length === 0 &&
    evidence.errorsMatched === 0 &&
    next == null &&
    account === undefined
  )
    return null;
  return (
    <Card title={t('web.sai_trouble_observations')} hint={formatTimestamp(evidence.observedAt)}>
      {values.length > 0 && <p>{values.join(' · ')}</p>}
      {account !== undefined && (
        <p>
          {t(accountStatuses[account.status])}
          {account.usageVerifiedAt !== undefined && (
            <>
              {' '}
              ·{' '}
              {t('web.sai_trouble_account_usage_at').replace(
                '{timestamp}',
                formatTimestamp(account.usageVerifiedAt),
              )}
            </>
          )}
        </p>
      )}
      {next != null && <p>{t(nextChecks[next])}</p>}
      {evidence.errorsMatched > 0 && (
        <p>
          {t('web.sai_trouble_errors').replace(
            '{count}',
            evidence.errorsMatched.toLocaleString('fa-IR'),
          )}
        </p>
      )}
      {evidence.steps.length > 0 && (
        <ol className="stack">
          {evidence.steps.map((step, index) => (
            <li key={index}>
              {t('web.sai_trouble_step').replace('{number}', step.number.toLocaleString('fa-IR'))}
              {' · '}
              {step.author === 'AI' ? t('web.sai_trouble_ai') : t('web.sai_trouble_staff')}
              {' · '}
              {t(results[step.result])}
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
