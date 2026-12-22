/**
 * Message templates.
 *
 * Trainers already talk to clients on WhatsApp and SMS, and a client app is
 * not something they asked for. So rather than a messaging backend, the app
 * writes the message — with the client's name, balance and next session filled
 * in — and hands it (lib/send-message.ts) to the app the trainer already uses.
 */

import { i18nFor, type Locale } from '@/i18n';

export interface MessageContext {
  firstName: string;
  trainerName: string;
  creditsRemaining: number;
  /** When the next session starts, as stored. */
  nextSession?: string | null;
  owed?: { minor: number; currency: string } | null;
  /** A goal just reached, for the congratulations message. */
  goalTitle?: string | null;
  /** The day a pack with sessions left on it ends. */
  nextExpiry?: string | null;
}

export type MessageKind = 'renewal' | 'reminder' | 'missed' | 'invoice' | 'goal' | 'progress' | 'expiring';

export const MESSAGE_KINDS: readonly MessageKind[] = ['renewal', 'expiring', 'reminder', 'missed', 'invoice', 'goal', 'progress'];

/**
 * One message, in the language it will be read in.
 *
 * That is the client's, not always the trainer's: a coach in Manama may run
 * the app in English and write to half the roster in Arabic. So the language
 * is an argument, and dates and amounts inside the text follow it too.
 */
export function buildMessage(kind: MessageKind, c: MessageContext, locale: Locale): string {
  const { t, money, date, time } = i18nFor(locale, 'latn');
  const who = { name: c.firstName, coach: c.trainerName };
  switch (kind) {
    case 'renewal':
      return c.creditsRemaining > 0 ? t('messages.renewal', { ...who, count: c.creditsRemaining }) : t('messages.renewalOut', who);
    // Only offered with a pack that is ending; without one there is nothing to say but "renew".
    case 'expiring':
      return c.nextExpiry ? t('messages.expiring', { ...who, date: date(c.nextExpiry, 'long') }) : buildMessage('renewal', c, locale);
    case 'reminder':
      return c.nextSession
        ? t('messages.reminder', { ...who, when: t('messages.at', { day: date(c.nextSession, 'long'), time: time(c.nextSession) }) })
        : t('messages.reminderNone', who);
    case 'missed': return t('messages.missed', who);
    case 'invoice':
      return c.owed ? t('messages.invoice', { ...who, amount: money(c.owed.minor, c.owed.currency) }) : t('messages.invoiceNone', who);
    case 'goal': return c.goalTitle ? t('messages.goal', { ...who, goal: c.goalTitle }) : t('messages.goalNone', who);
    case 'progress': return t('messages.progress', who);
  }
}
