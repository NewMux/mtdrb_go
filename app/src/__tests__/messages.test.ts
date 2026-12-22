/**
 * The messages a trainer sends: in the client's language, with the client's
 * own figures, and never with a hole where a figure is missing.
 */

import { buildMessage, MESSAGE_KINDS, type MessageContext } from '@/features/messages';

const CLIENT: MessageContext = {
  firstName: 'Dana', trainerName: 'Sam', creditsRemaining: 2,
  nextSession: new Date(2026, 11, 17, 18, 30).toISOString(), owed: { minor: 30_000, currency: 'EUR' }, goalTitle: 'Back Squat 100 kg',
  nextExpiry: '2026-12-28',
};
const BARE: MessageContext = { firstName: 'Dana', trainerName: 'Sam', creditsRemaining: 0 };

describe('messages', () => {
  it.each(MESSAGE_KINDS)('writes a complete %s message in both languages, with or without the figures', (kind) => {
    for (const context of [CLIENT, BARE]) {
      const en = buildMessage(kind, context, 'en');
      const ar = buildMessage(kind, context, 'ar');
      for (const text of [en, ar]) {
        expect(text).toContain('Dana');
        expect(text).not.toMatch(/[{}]|undefined|null|NaN|Invalid/);
      }
      expect(ar).toMatch(/[\u0600-\u06FF]/);
      expect(en).not.toMatch(/[\u0600-\u06FF]/);
    }
  });

  it('says how many sessions are left, and speaks differently when none are', () => {
    expect(buildMessage('renewal', CLIENT, 'en')).toContain('2 sessions');
    expect(buildMessage('renewal', { ...CLIENT, creditsRemaining: 1 }, 'en')).toMatch(/1 session\b/);
    expect(buildMessage('renewal', BARE, 'en')).not.toMatch(/\b0\b/);
    // Overdrawn: a negative balance is never read out to the client.
    expect(buildMessage('renewal', { ...BARE, creditsRemaining: -3 }, 'en')).not.toContain('3');
  });

  it('gives the next session at the time on the wall', () => {
    const text = buildMessage('reminder', CLIENT, 'en');
    expect(text).toMatch(/17/);
    expect(text).toMatch(/18:30|6:30/);
  });

  it('gives the day a pack ends, in the language it is read in', () => {
    expect(buildMessage('expiring', CLIENT, 'en')).toContain('28 December');
    expect(buildMessage('expiring', CLIENT, 'ar')).toMatch(/28 ديسمبر/);
  });

  it('names the amount owed and the goal reached', () => {
    expect(buildMessage('invoice', CLIENT, 'en')).toContain('300');
    expect(buildMessage('goal', CLIENT, 'en')).toContain('Back Squat 100 kg');
  });
});
