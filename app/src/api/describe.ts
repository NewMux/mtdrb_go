/**
 * Turns a failed request into a sentence a trainer can act on.
 *
 * One place, so that every screen that talks to the server answers the same
 * refusal the same way, in both languages, and none of them shows the
 * server's English message to someone reading the app in Arabic. The server's
 * message is the last resort, for a code nothing here knows yet.
 */

import { ApiError, DEMO_READ_ONLY, NetworkError } from '@/api/client';
import type { I18n, TKey } from '@/i18n';

export function describeError(cause: unknown, { t }: I18n, offline: TKey = 'errors.offline'): string {
  if (cause instanceof NetworkError) return t(offline);
  if (!(cause instanceof ApiError)) {
    return cause instanceof Error ? cause.message : t('common.somethingWrong');
  }
  switch (cause.code) {
    case DEMO_READ_ONLY:
      return t('demo.readOnly');
    case 'rate_limited':
      return t('errors.rateLimited');
    // Only where the server enforces plans (PLAN_ENFORCEMENT); the single
    // plan has no limits or gated features to refuse.
    case 'subscription_inactive':
      return t('plan.readOnlyBody');
    case 'currency_locked':
      return t('errors.currencyLocked');
    case 'invalid_mfa_code':
      return t('security.wrongCode');
    case 'reset_link_invalid':
      return t('resetPassword.linkInvalid');
    case 'invalid_credentials':
      return cause.fields?.current_password ? t('errors.wrongPassword') : t('signIn.badCredentials');
    case 'email_taken':
      return t('errors.emailTaken');
    case 'validation_failed': {
      const fields = cause.fields ? Object.values(cause.fields) : [];
      // The message names the field; the field's own text ("must be 1 to
      // 365") only makes sense beside it.
      return cause.message || fields[0] || t('common.somethingWrong');
    }
    default:
      return cause.message;
  }
}
