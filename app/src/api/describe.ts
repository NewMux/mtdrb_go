/**
 * Turns a failure into a sentence a trainer can act on.
 *
 * One place, so that every screen that talks to the server answers the same
 * refusal the same way, in both languages, and none of them shows the
 * server's English message to someone reading the app in Arabic.
 */

import { ApiError, DEMO_READ_ONLY, NetworkError } from '@/api/client';
import { StorageError } from '@/db/types';
import type { I18n, TKey } from '@/i18n';

const REFUSALS = [
  'insufficient_credits', 'invalid_state_transition', 'invoice_not_payable', 'overpayment', 'scheduling_conflict',
  'buffer_violation', 'session_cancelled', 'stale_program', 'not_found', 'validation_failed', 'already_signed',
  'tag_exists', 'upload_incomplete',
] as const;

/**
 * Why the server said no, for a refusal that arrives as a code and a message:
 * a request that failed, or an operation the sync screen lists.
 *
 * In English the server's own sentence is the better one, because it names
 * the amounts and the fields. In any other language that sentence is no use,
 * so the code decides, and a code nothing here knows is shown as it is for
 * whoever they ask for help.
 */
export function describeRefusal(code: string | null | undefined, message: string | null | undefined, { t, locale }: Pick<I18n, 't' | 'locale'>): string {
  if (locale === 'en' && message) return message;
  const known = REFUSALS.find((x) => x === code);
  if (known) return t(`errors.refusals.${known}`);
  return code ? t('errors.refusals.unknown', { code }) : t('outboxScreen.serverRefused');
}

export function describeError(cause: unknown, i18n: I18n, offline: TKey = 'errors.offline'): string {
  const { t } = i18n;
  if (cause instanceof NetworkError) return t(offline);
  if (cause instanceof StorageError) return t('errors.device');
  if (!(cause instanceof ApiError)) {
    // Ours are plain Errors written in the language on screen. A bug of ours
    // (a TypeError) or a failure inside a library (which carries a code) is in
    // English, and means nothing to a trainer in any language.
    const plain = cause instanceof Error && cause.name === 'Error' && !('code' in cause);
    const ours = plain && (i18n.locale === 'en' || /[\u0600-\u06FF]/.test(cause.message));
    return ours ? cause.message : t('common.somethingWrong');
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
      return describeRefusal(cause.code, cause.message || fields[0] || null, i18n);
    }
    default:
      return describeRefusal(cause.code, cause.message, i18n);
  }
}
