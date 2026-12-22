/**
 * What the settings screens share: reading the practice once, saving it with
 * or without signal, and saying plainly which of the two happened.
 */

import React, { useCallback, useRef, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';

import type { SettingsPatch } from '@/api/account';
import { describeError } from '@/api/describe';
import { COUNTRIES } from '@/features/onboarding';
import {
  DEFAULT_INACTIVE_DAYS, DEFAULT_LOW_BALANCE, inactiveAfterDays, lowBalanceThreshold, practiceProfile, saveSettings, type PracticeProfile,
} from '@/features/settings';
import { useT, type I18n, type TKey } from '@/i18n';
import { DEMO, useApp, useQuery } from '@/state/app';
import { Banner, Body, Button, EmptyState, tap } from './components';
import { space } from './theme';

/** Whether this person may change the practice. The server decides; this only shows it. */
export function useIsOwner(): boolean {
  const { account } = useApp();
  return DEMO || account?.role === 'owner';
}

/** Credits left at which this practice calls a client low (Settings → Policies). */
export function useLowBalance(): number {
  return useQuery((db) => lowBalanceThreshold(db), []).data ?? DEFAULT_LOW_BALANCE;
}

/** Days without training after which this practice calls a client inactive (Settings → Policies). */
export function useInactiveAfter(): number {
  return useQuery((db) => inactiveAfterDays(db), []).data ?? DEFAULT_INACTIVE_DAYS;
}

/**
 * A page of practice settings. The form starts from the first answer and is
 * then the trainer's: a sync landing while they type must not put the old
 * words back. Someone who may not change it sees it, and is told why not.
 */
export function PracticePage({ children }: {
  children: (start: PracticeProfile, live: PracticeProfile, canEdit: boolean) => React.ReactNode;
}) {
  const { t } = useT();
  const canEdit = useIsOwner();
  const profile = useQuery((db) => practiceProfile(db), []);
  const start = useRef<PracticeProfile | null>(null);
  if (!start.current && profile.data) start.current = profile.data;

  if (!start.current || !profile.data) {
    return (
      <Body>
        {profile.loading ? null : <EmptyState icon="offline" title={t('settings.notYet')} message={t('settings.notYetBody')} />}
      </Body>
    );
  }
  return (
    <Body keyboard>
      {canEdit ? null : <Banner message={t('settings.readOnly')} tone="gray" icon="lock" style={{ marginHorizontal: space.lg }} />}
      <View pointerEvents={canEdit ? 'auto' : 'none'}>{children(start.current, profile.data, canEdit)}</View>
    </Body>
  );
}

/** Saves settings; goes back once the server has them. */
export function useSaveSettings() {
  const { db, api, touch, syncNow, updateAccount, account } = useApp();
  const router = useRouter();
  const i18n = useT();
  const { t } = i18n;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'red' | 'gray'; message: string } | null>(null);

  const save = useCallback(async (patch: SettingsPatch) => {
    if (!db) return;
    setBusy(true);
    setNote(null);
    try {
      const outcome = await saveSettings(db, DEMO ? null : api, patch);
      if (outcome.status === 'refused') {
        setNote({ tone: 'red', message: describeError(outcome.error, i18n) });
        touch();
        return;
      }
      // Amounts everywhere are written in the signed-in account's currency.
      if (patch.currency && patch.currency !== account?.currency) await updateAccount({ currency: patch.currency });
      tap('success');
      touch();
      if (outcome.status === 'queued') {
        setNote({ tone: 'gray', message: t('settings.queued') });
        void syncNow();
      } else {
        router.back();
      }
    } catch (cause) {
      setNote({ tone: 'red', message: describeError(cause, i18n) });
    } finally {
      setBusy(false);
    }
  }, [db, api, touch, syncNow, updateAccount, account?.currency, router, i18n, t]);

  return { save, busy, note };
}

/** The Save button of a settings page, with what came of the last press above it. */
export function SaveBar({ form, disabled, onSave, hidden }: {
  form: Pick<ReturnType<typeof useSaveSettings>, 'busy' | 'note'>;
  disabled?: boolean;
  onSave: () => void;
  hidden?: boolean;
}) {
  const { t } = useT();
  if (hidden) return null;
  return (
    <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
      {form.note ? (
        <Banner message={form.note.message} tone={form.note.tone} icon={form.note.tone === 'gray' ? 'offline' : undefined} />
      ) : null}
      <Button label={t('settings.saveChanges')} variant="filled" full busy={form.busy} disabled={disabled} onPress={onSave} />
    </View>
  );
}

/** A country's name in the app's language, for any country and not only ours. */
export function countryName(code: string | null, { t, locale }: Pick<I18n, 't' | 'locale'>): string {
  if (!code) return '';
  if ((COUNTRIES as readonly string[]).includes(code)) return t(`countries.${code}` as TKey);
  try {
    return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}
