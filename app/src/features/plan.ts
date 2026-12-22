/**
 * The practice's plan, as the device knows it.
 *
 * There is one plan with the whole product (docs/PLAN-v2.md), so nothing here
 * gates a feature or counts clients. What is left is whether the account is
 * read-only, and that is a lock the server applies only where it runs with
 * PLAN_ENFORCEMENT on — which it does only once the plan can be bought in
 * the app. Until then a trial that ends changes nothing, and the device must
 * not invent a lock or a countdown from the trial date it mirrors: a trainer
 * told "your trial ends in 3 days" with no way to pay has been told something
 * false. So `enforced` comes from the server (GET /v1/subscription), and
 * without it the answer is "not locked".
 *
 * It reads the mirrored settings row, so it works in a basement too. The rule
 * is the server's (internal/subscription), repeated here for display only.
 */

import type { Database } from '@/db/types';

export interface PracticeSettings {
  id: string;
  business_name: string | null;
  currency: string | null;
  timezone: string | null;
  country: string | null;
  language: string | null;
  week_start: number | null;
  session_timeout_days: number | null;
  plan: 'trial' | 'pro' | null;
  plan_status: 'active' | 'past_due' | 'cancelled' | null;
  trial_ends_at: string | null;
  plan_renews_on: string | null;
  cancel_at_period_end: number | null;
  onboarded_at: string | null;
}

/** The practice's mirrored settings row, or null before the first sync. */
export async function practiceSettings(db: Database): Promise<PracticeSettings | null> {
  return db.selectOne<PracticeSettings>(
    `SELECT id, business_name, currency, timezone, country, language, week_start,
            session_timeout_days, plan,
            plan_status, trial_ends_at, plan_renews_on, cancel_at_period_end, onboarded_at
       FROM settings LIMIT 1`,
  );
}

export interface PlanState {
  plan: 'trial' | 'pro';
  /** Read-only until renewed. Never true unless the server enforces plans. */
  lapsed: boolean;
  /**
   * Whole days left in a trial, rounded up; null when not on trial or when
   * nothing is enforced (there is nothing to count down to).
   */
  trialDaysLeft: number | null;
  cancelling: boolean;
}

export interface PlanOptions {
  now?: Date;
  /** The server's `enforced` (GET /v1/subscription). Unknown means no. */
  enforced?: boolean;
}

const DAY_MS = 86_400_000;

export function planState(row: PracticeSettings | null, { now = new Date(), enforced = false }: PlanOptions = {}): PlanState | null {
  if (!row?.plan) return null;
  const at = now.getTime();
  const cancelling = row.cancel_at_period_end === 1;
  // A row mirrored before the single-plan migration may still say "starter";
  // it is the same whole product as Pro.
  const plan = row.plan === 'trial' ? 'trial' : 'pro';
  if (!enforced) return { plan, lapsed: false, trialDaysLeft: null, cancelling };

  let lapsed = false;
  let trialDaysLeft: number | null = null;
  if (plan === 'trial') {
    const ends = row.trial_ends_at ? Date.parse(row.trial_ends_at) : NaN;
    lapsed = Number.isNaN(ends) || at >= ends;
    trialDaysLeft = Number.isNaN(ends) ? 0 : Math.max(0, Math.ceil((ends - at) / DAY_MS));
  } else if (row.plan_status === 'cancelled') {
    lapsed = true;
  } else if (cancelling && row.plan_renews_on) {
    // The paid period runs to the end of its renewal day.
    lapsed = at >= Date.parse(`${row.plan_renews_on}T00:00:00Z`) + DAY_MS;
  }
  return { plan, lapsed, trialDaysLeft, cancelling };
}
