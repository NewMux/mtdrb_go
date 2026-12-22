/**
 * Setting up a new practice: eight short pages between sign-up and Today.
 *
 * Only what shapes everything after it — where the practice is (its clock,
 * its currency, its working week), its VAT, its hours, where it trains, what
 * it sells, how clients pay it, the units the trainer thinks in, and the first
 * client. Every page but the practice's name can be skipped: a trainer with a
 * client waiting should reach Today in a few taps, and the checklist on Today
 * picks up what was skipped.
 *
 * Each answer is saved as it is given (src/features/onboarding): the mirrored
 * settings take it at once, the server gets it now if there is signal and on
 * the next sync if not, and the page and the typed answers survive the app
 * being closed. The root gate sends the owner here until they finish; Settings
 * opens it again for anyone who wants to run through it later.
 *
 * Rebuilt from origin/main's onboarding in this branch's iOS idiom, with the
 * hours and payment-details pages main lacked.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { describeError } from '@/api/describe';
import type { PaymentMethod, Settings } from '@/api/account';
import { createClient } from '@/features/actions';
import { quickGoal, saveGoal, type GoalKind } from '@/features/goals';
import {
  COUNTRIES, defaultVatRate, defaultWeekStart, finishSetup, flushSetup, formatIban, leviesVat, loadDraft, queueSetup,
  saveDraft, savedStep, saveStep, SETUP_STEPS, validIban, validTrn, type SetupStep,
} from '@/features/onboarding';
import { practiceSettings } from '@/features/plan';
import { paymentMethods, savePaymentMethod } from '@/features/settings';
import { cleanHours, normaliseTime, weekOrder, type Interval } from '@/features/working-hours';
import { useT, type TKey } from '@/i18n';
import { currencyForCountry, deviceCountry, deviceTimeZone } from '@/lib/locale';
import { DEMO, useApp } from '@/state/app';
import { useAttempt } from '@/state/notice';
import {
  Banner, Button, Card, Field, FieldRow, HStack, IconTile, ListRow, ProgressBar, Section, Segmented,
  Spacer, T, ToggleRow, VStack,
} from '@/ui/components';
import { currencyExponent, moneyInput, parseMoney, parseReps } from '@/ui/format';
import { KindGrid } from '@/ui/goals';
import type { IconName } from '@/ui/icon';
import { latinDigits, normaliseNumber } from '@/ui/format';
import { space, useTheme, type Hue } from '@/ui/theme';

const PLACE_KINDS = ['studio', 'gym', 'outdoor', 'online'] as const;

const STEP_ICON: Record<SetupStep, { icon: IconName; hue: Hue }> = {
  practice: { icon: 'globe', hue: 'tint' },
  tax: { icon: 'receipt', hue: 'orange' },
  hours: { icon: 'clock', hue: 'indigo' },
  location: { icon: 'location', hue: 'red' },
  offer: { icon: 'cart', hue: 'green' },
  payment: { icon: 'bank', hue: 'teal' },
  units: { icon: 'scale', hue: 'purple' },
  client: { icon: 'personAdd', hue: 'pink' },
};

/** Everything typed so far, kept on the device so a closed app resumes. */
interface Draft {
  business: string;
  country: string | null;
  currency: string;
  timezone: string;
  registered: boolean;
  trn: string;
  rate: string;
  inclusive: boolean;
  /** Weekday ("0" Sunday) to its one interval, or absent for a day off. */
  hours: Record<string, Interval>;
  place: string;
  placeKind: (typeof PLACE_KINDS)[number];
  offerName: string;
  offerSessions: string;
  offerPrice: string;
  offerDays: string;
  holder: string;
  bank: string;
  iban: string;
  instructions: string;
  /** The payment method these answers are saved as, once there is one. */
  methodId?: string;
  /** Its other details (SWIFT and so on), which this page does not ask for. */
  methodDetails?: PaymentMethod['details'];
  clientName: string;
  clientPhone: string;
  /** A goal kind (lose_weight…), or a trainer's own words from an older draft. */
  clientGoal: string;
}

/** The goals a first client usually has: six cards fit the last page of the wizard. */
const WIZARD_GOALS: GoalKind[] = ['lose_weight', 'gain_muscle', 'get_stronger', 'endurance', 'general_health', 'rehab'];

/** A working week to start from: 06:00 to 20:00, the country's weekdays. */
function defaultHours(weekStart: number): Record<string, Interval> {
  const out: Record<string, Interval> = {};
  weekOrder(weekStart).slice(0, 5).forEach((day) => { out[day] = ['06:00', '20:00']; });
  return out;
}

/** Basis points as the percentage people type: 500 is "5". */
const percent = (bp: number) => String(bp / 100);

export default function OnboardingScreen() {
  const i18n = useT();
  const { t } = i18n;
  const { api, db, account, prefs, setPrefs, syncNow, touch, updateAccount } = useApp();
  const router = useRouter();
  // Opened from Settings rather than sent by the gate: there is somewhere to
  // go back to, so the first page offers Close.
  const { from } = useLocalSearchParams<{ from?: string }>();
  const insets = useSafeAreaInsets();
  const { c } = useTheme();

  const attempt = useAttempt();
  const [step, setStep] = useState<SetupStep | null>(null);
  const [draft, setDraftState] = useState<Draft | null>(null);
  const [locked, setLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState(false);

  // Start from, in order: what was typed last time, the server's settings
  // (when there is signal), the mirrored row, and what the device says.
  useEffect(() => {
    if (!db) return;
    let cancelled = false;
    void attempt(async () => {
      const saved = await loadDraft<Draft>(db);
      const local = await practiceSettings(db);
      const banks = (await paymentMethods(db)).filter((m) => m.kind === 'bank_transfer');
      const bank = banks.find((m) => m.id === saved.methodId) ?? banks[0];
      const remote = DEMO ? null : await api.get<Settings>('/v1/settings').catch(() => null);
      const country = saved.country ?? remote?.country ?? local?.country ?? deviceCountry() ?? null;
      const weekStart = remote?.week_start ?? local?.week_start ?? defaultWeekStart(country);
      const name = account?.display_name ?? '';
      const fresh: Draft = {
        business: remote?.business_name ?? local?.business_name ?? '',
        country,
        currency: remote?.currency ?? local?.currency ?? account?.currency ?? 'USD',
        timezone: remote?.timezone ?? deviceTimeZone() ?? local?.timezone ?? 'UTC',
        registered: remote?.vat_registered ?? false,
        trn: remote?.trn ?? '',
        rate: percent(remote?.vat_rate_bp ?? defaultVatRate(country ?? '')),
        inclusive: remote?.prices_include_vat ?? true,
        hours: (remote?.working_hours && Object.keys(remote.working_hours).length > 0)
          ? Object.fromEntries(Object.entries(remote.working_hours).map(([d, list]) => [d, list[0] as Interval]))
          : defaultHours(weekStart),
        place: t('onboarding.placeDefault'),
        placeKind: 'studio',
        offerName: t('onboarding.offerDefault'),
        offerSessions: '10',
        offerPrice: '',
        offerDays: '90',
        holder: name,
        bank: '',
        iban: '',
        instructions: '',
        clientName: '',
        clientPhone: '',
        clientGoal: '',
      };
      if (cancelled) return;
      setLocked(remote?.currency_locked ?? false);
      // The bank details saved on this device win over a draft left half way
      // through: Settings may have changed or removed them since, and the old
      // answers must not go back over an IBAN that was corrected.
      setDraftState({
        ...fresh, ...saved,
        methodId: bank?.id,
        methodDetails: bank?.details,
        ...(bank ? {
          holder: bank.details?.account_holder ?? '',
          bank: bank.details?.bank_name ?? '',
          iban: formatIban(bank.details?.iban ?? ''),
          instructions: bank.instructions,
        } : {}),
      });
      setStep(await savedStep(db));
    });
    return () => { cancelled = true; };
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db]);

  const set = (patch: Partial<Draft>) => {
    setDraftState((d) => {
      const next = { ...(d as Draft), ...patch };
      if (db) void attempt(() => saveDraft(db, next));
      return next;
    });
  };

  const index = step ? SETUP_STEPS.indexOf(step) : 0;
  const total = SETUP_STEPS.length;

  const goTo = async (next: SetupStep) => {
    setError(null);
    setStep(next);
    if (db) await attempt(() => saveStep(db, next));
  };
  const advance = () => goTo(SETUP_STEPS[Math.min(index + 1, total - 1)]!);
  const back = () => goTo(SETUP_STEPS[Math.max(index - 1, 0)]!);

  /**
   * Saves one page's answer and moves on.
   *
   * With signal the server answers before the page turns, so a refusal (a TRN
   * it will not take, a currency already used) is shown on the page it
   * belongs to. Without signal the answer waits in the queue and the page
   * turns anyway; the next sync sends it.
   */
  const commit = async (requests: Parameters<typeof queueSetup>[1][], after?: () => Promise<void>) => {
    if (!db) return;
    setBusy(true);
    setError(null);
    try {
      const keys = new Set<string>();
      for (const request of requests) keys.add(await queueSetup(db, request));
      let earlier: string | null = null;
      if (!DEMO) {
        const result = await flushSetup(db, api);
        // This page's own answer refused: stay, so it can be answered again.
        const own = result.refused.find((r) => keys.has(r.request.key));
        if (own) {
          setError(describeError(own.error, i18n));
          touch();
          return;
        }
        // An answer from an earlier page, queued without signal, refused
        // now: this page's answer went through, so move on (answering it
        // again would send it twice) and say what the server would not take.
        const first = result.refused[0]?.error;
        earlier = first ? describeError(first, i18n) : null;
        setQueued(result.offline);
      }
      if (after) await after();
      touch();
      await advance();
      if (earlier) setError(t('onboarding.earlierRefused', { reason: earlier }));
    } catch (cause) {
      setError(describeError(cause, i18n));
    } finally {
      setBusy(false);
    }
  };

  const countryOptions = useMemo(() => COUNTRIES.map((code) => ({ code, label: t(`countries.${code}` as TKey) })), [t]);

  if (!step || !draft) {
    return <View style={{ flex: 1, backgroundColor: c.bg }} />;
  }

  const currency = draft.currency.trim().toUpperCase();
  const currencyOk = /^[A-Z]{3}$/.test(currency);

  /* ─────────────────────────────── pages ─────────────────────────────── */

  const savePractice = () => commit([{
    method: 'PATCH',
    path: '/v1/settings',
    body: {
      business_name: draft.business.trim(),
      timezone: draft.timezone.trim(),
      ...(draft.country ? { country: draft.country } : {}),
      ...(!locked && currency !== account?.currency ? { currency } : {}),
    },
  }], async () => {
    if (!locked && currency !== account?.currency) await updateAccount({ currency });
    // The country decides the rate the next page starts from.
    if (draft.country && !draft.registered) set({ rate: percent(defaultVatRate(draft.country)) });
  });

  const rateBp = Math.round(Number(normaliseNumber(draft.rate)) * 100);
  const taxOk = !draft.registered || (validTrn(draft.country, draft.trn) && Number.isFinite(rateBp) && rateBp >= 0 && rateBp <= 10000);
  const saveTax = () => commit([{
    method: 'PATCH',
    path: '/v1/settings',
    body: draft.registered
      ? { vat_registered: true, trn: draft.trn, vat_rate_bp: rateBp, prices_include_vat: draft.inclusive }
      : { vat_registered: false, prices_include_vat: draft.inclusive },
  }]);

  const weekStart = defaultWeekStart(draft.country);
  const hoursChecked = cleanHours(Object.fromEntries(Object.entries(draft.hours).map(([d, i]) => [d, [i]])));
  const saveHours = () => {
    if (!hoursChecked.ok) return;
    void commit([{ method: 'PATCH', path: '/v1/settings', body: { working_hours: hoursChecked.hours } }]);
  };

  const savePlace = () => commit([{
    method: 'POST', path: '/v1/locations', body: { name: draft.place.trim(), kind: draft.placeKind },
  }]);

  const price = parseMoney(draft.offerPrice, currency);
  const sessions = parseReps(draft.offerSessions);
  const days = draft.offerDays.trim() === '' ? null : parseReps(draft.offerDays);
  const offerOk = draft.offerName.trim() !== '' && price !== null && price > 0 && !!sessions && sessions > 0
    && (draft.offerDays.trim() === '' || (days !== null && days > 0));
  const saveOffer = () => commit([{
    method: 'POST',
    path: '/v1/package-offers',
    body: {
      name: draft.offerName.trim(), kind: 'session_pack', credits: sessions, price_minor: price,
      price_includes_vat: draft.inclusive, ...(days ? { validity_days: days } : {}),
    },
  }]);

  const ibanOk = validIban(draft.iban);
  const paymentOk = ibanOk && draft.holder.trim() !== '';
  // Queued like any record, so it is on this device's Payment Details at once.
  // Answering this page again changes the same method; it never adds a second.
  const savePayment = () => commit([], async () => {
    if (!db) return;
    const methodId = await savePaymentMethod(db, {
      id: draft.methodId,
      kind: 'bank_transfer',
      label: draft.bank.trim() || t('onboarding.payment.label'),
      details: { ...draft.methodDetails, account_holder: draft.holder, bank_name: draft.bank, iban: draft.iban },
      instructions: draft.instructions,
      isDefault: true,
    });
    set({ methodId });
    void syncNow();
  });

  const finish = async (withClient = true) => {
    if (!db) return;
    setBusy(true);
    setError(null);
    try {
      // Offline-first like any other client: queued now, sent with the rest.
      if (withClient && draft.clientName.trim() !== '') {
        const clientId = await createClient(db, draft.clientName.trim(), {
          phone: draft.clientPhone.trim() || undefined,
        });
        // A goal with its kind only; the target is set on their profile.
        const goal = quickGoal(draft.clientGoal, t);
        if (goal) await saveGoal(db, { ...goal, clientId });
      }
      await finishSetup(db);
      touch();
      if (!DEMO) {
        await flushSetup(db, api);
        void syncNow();
      }
      router.replace('/');
    } catch (cause) {
      setError(describeError(cause, i18n));
    } finally {
      setBusy(false);
    }
  };

  const skippable = step !== 'practice';

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + space.md, paddingBottom: insets.bottom + space.xxl, flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <View style={{ width: '100%', maxWidth: 560, alignSelf: 'center' }}>
          {/* Back, where we are, and Skip. */}
          <HStack justify="space-between" style={{ paddingHorizontal: space.sm, minHeight: 44 }}>
            {index > 0
              ? <Button label={t('common.back')} icon="chevronLeft" variant="plain" size="medium" onPress={() => { void back(); }} />
              : from === 'settings' && router.canGoBack()
                ? <Button label={t('common.close')} variant="plain" size="medium" onPress={() => router.back()} />
                : <View style={{ width: 44 }} />}
            <T variant="footnote" tone="label2" weight="600">{t('onboarding.stepOf', { n: index + 1, total })}</T>
            {skippable
              ? <Button label={t('onboarding.skip')} variant="plain" size="medium" onPress={() => { void (step === 'client' ? finish(false) : advance()); }} />
              : <View style={{ width: 44 }} />}
          </HStack>
          <View style={{ paddingHorizontal: space.xl, marginTop: space.xs }}>
            <ProgressBar value={(index + 1) / total} />
          </View>

          <View style={{ paddingHorizontal: space.xl, marginTop: space.xl }}>
            <IconTile icon={STEP_ICON[step].icon} hue={STEP_ICON[step].hue} size={52} />
            <Spacer size={space.lg} />
            <T variant="largeTitle">{t(`onboarding.${step}.title` as TKey)}</T>
            <T variant="body" tone="label2" style={{ marginTop: 6 }}>{t(`onboarding.${step}.body` as TKey)}</T>
          </View>

          {error ? <Banner message={error} tone="red" style={{ marginHorizontal: space.lg, marginTop: space.lg }} /> : null}
          {queued && !error ? (
            <Banner message={t('onboarding.queued')} tone="gray" icon="offline" style={{ marginHorizontal: space.lg, marginTop: space.lg }} />
          ) : null}

          {step === 'practice' ? (
            <>
              <Section>
                <FieldRow first label={t('business.businessName')} value={draft.business} onChangeText={(business) => set({ business })} autoCapitalize="words" placeholder={t('onboarding.required')} />
              </Section>
              <Section title={t('business.country')} footer={t('business.countryHint')}>
                {countryOptions.map((o, i) => (
                  <ListRow
                    key={o.code}
                    first={i === 0}
                    title={o.label}
                    accessory={draft.country === o.code ? 'check' : 'none'}
                    onPress={() => set({
                      country: o.code,
                      // A practice moving country before any money exists
                      // keeps its books in that country's currency.
                      ...(!locked ? { currency: currencyForCountry(o.code) ?? draft.currency } : {}),
                    })}
                  />
                ))}
              </Section>
              <Section footer={locked ? t('business.currencyLocked') : t('onboarding.practice.currencyHint')}>
                {locked
                  ? <ListRow first title={t('business.currency')} value={currency} accessory="none" />
                  : <FieldRow first label={t('business.currency')} value={draft.currency} onChangeText={(v) => set({ currency: v.toUpperCase().slice(0, 3) })} autoCapitalize="none" />}
                <FieldRow label={t('business.timezone')} value={draft.timezone} onChangeText={(timezone) => set({ timezone })} autoCapitalize="none" />
              </Section>
              <Footer>
                <Button label={t('onboarding.continue')} variant="filled" full busy={busy}
                  disabled={draft.business.trim() === '' || !currencyOk || draft.timezone.trim() === ''}
                  onPress={() => { void savePractice(); }} />
              </Footer>
            </>
          ) : null}

          {step === 'tax' ? (
            <>
              {!leviesVat(draft.country) ? (
                <Banner tone="green" message={t('onboarding.tax.noVat', { country: draft.country ? t(`countries.${draft.country}` as TKey) : '' })} style={{ marginHorizontal: space.lg, marginTop: space.xl }} />
              ) : null}
              <Section>
                <ToggleRow first title={t('onboarding.tax.registered')} subtitle={t('onboarding.tax.registeredHint')} value={draft.registered} onChange={(registered) => set({ registered })} />
                {draft.registered ? (
                  <>
                    <FieldRow label={t('onboarding.tax.trn')} value={draft.trn} onChangeText={(trn) => set({ trn: latinDigits(trn) })} keyboardType="number-pad" autoCapitalize="none" placeholder="100…" />
                    <FieldRow label={t('onboarding.tax.rate')} value={draft.rate} onChangeText={(rate) => set({ rate })} keyboardType="decimal-pad" suffix="%" />
                  </>
                ) : null}
                <ToggleRow title={t('packages.includesVat')} subtitle={t('packages.includesVatHint')} value={draft.inclusive} onChange={(inclusive) => set({ inclusive })} />
              </Section>
              {draft.registered && draft.trn.trim() !== '' && !validTrn(draft.country, draft.trn)
                ? <T variant="footnote" tone="red" style={{ marginHorizontal: space.xxl, marginTop: space.sm }}>{t('onboarding.tax.trnHint')}</T>
                : null}
              <Footer>
                <Button label={t('onboarding.continue')} variant="filled" full busy={busy} disabled={!taxOk} onPress={() => { void saveTax(); }} />
              </Footer>
            </>
          ) : null}

          {step === 'hours' ? (
            <>
              <Section footer={t('business.hoursFormat')}>
                {weekOrder(weekStart).map((day, i) => {
                  const interval = draft.hours[day];
                  return (
                    <View key={day}>
                      <ToggleRow
                        first={i === 0}
                        title={t(`weekdays.${day}` as TKey)}
                        subtitle={interval ? undefined : t('business.dayOff')}
                        value={!!interval}
                        onChange={(on) => {
                          const hours = { ...draft.hours };
                          if (on) hours[day] = ['06:00', '20:00']; else delete hours[day];
                          set({ hours });
                        }}
                      />
                      {interval ? (
                        <HStack gap={0}>
                          <View style={{ flex: 1 }}>
                            <FieldRow compact label={t('business.from')} value={interval[0]} keyboardType="numbers-and-punctuation" autoCapitalize="none"
                              onChangeText={(v) => set({ hours: { ...draft.hours, [day]: [v, interval[1]] } })} />
                          </View>
                          <View style={{ flex: 1 }}>
                            <FieldRow compact label={t('business.to')} value={interval[1]} keyboardType="numbers-and-punctuation" autoCapitalize="none"
                              onChangeText={(v) => set({ hours: { ...draft.hours, [day]: [interval[0], v] } })} />
                          </View>
                        </HStack>
                      ) : null}
                    </View>
                  );
                })}
              </Section>
              {!hoursChecked.ok
                ? <T variant="footnote" tone="red" style={{ marginHorizontal: space.xxl, marginTop: space.sm }}>
                    {t('onboarding.hours.invalid', { day: t(`weekdays.${hoursChecked.day}` as TKey) })}
                  </T>
                : null}
              <Footer>
                <Button label={t('onboarding.continue')} variant="filled" full busy={busy} disabled={!hoursChecked.ok}
                  onPress={() => {
                    // Typed as "9" or "930"; stored the way the server wants.
                    set({ hours: Object.fromEntries(Object.entries(draft.hours).map(([d, [a, b]]) => [d, [normaliseTime(a) ?? a, normaliseTime(b) ?? b] as Interval])) });
                    saveHours();
                  }} />
              </Footer>
            </>
          ) : null}

          {step === 'location' ? (
            <>
              <Section footer={t('onboarding.location.later')}>
                <FieldRow first label={t('locations.name')} value={draft.place} onChangeText={(place) => set({ place })} autoCapitalize="words" />
              </Section>
              <View style={{ marginHorizontal: space.lg, marginTop: space.lg }}>
                <Segmented
                  options={PLACE_KINDS.map((k) => ({ value: k, label: t(`locations.kind.${k}` as TKey) }))}
                  value={draft.placeKind}
                  onChange={(placeKind) => set({ placeKind })}
                />
              </View>
              <Footer>
                <Button label={t('onboarding.continue')} variant="filled" full busy={busy} disabled={draft.place.trim() === ''} onPress={() => { void savePlace(); }} />
              </Footer>
            </>
          ) : null}

          {step === 'offer' ? (
            <>
              <Section footer={t('packages.validityHint')}>
                <FieldRow first label={t('packages.name')} value={draft.offerName} onChangeText={(offerName) => set({ offerName })} />
                <FieldRow label={t('packages.credits')} value={draft.offerSessions} onChangeText={(offerSessions) => set({ offerSessions })} keyboardType="number-pad" />
                <FieldRow label={t('onboarding.offer.price')} value={draft.offerPrice} onChangeText={(offerPrice) => set({ offerPrice })} keyboardType="decimal-pad"
                  placeholder={moneyInput(0, currency)} suffix={currency} />
                <FieldRow label={t('onboarding.offer.days')} value={draft.offerDays} onChangeText={(offerDays) => set({ offerDays })} keyboardType="number-pad" />
              </Section>
              {draft.offerPrice.trim() !== '' && price === null
                ? <T variant="footnote" tone="red" style={{ marginHorizontal: space.xxl, marginTop: space.sm }}>
                    {t('onboarding.offer.priceInvalid', { places: currencyExponent(currency) })}
                  </T>
                : null}
              <Footer>
                <Button label={t('onboarding.continue')} variant="filled" full busy={busy} disabled={!offerOk} onPress={() => { void saveOffer(); }} />
              </Footer>
            </>
          ) : null}

          {step === 'payment' ? (
            <>
              <Section footer={t('onboarding.payment.footer')}>
                <FieldRow first label={t('onboarding.payment.holder')} value={draft.holder} onChangeText={(holder) => set({ holder })} autoCapitalize="words" />
                <FieldRow label={t('onboarding.payment.bank')} value={draft.bank} onChangeText={(bank) => set({ bank })} autoCapitalize="words" placeholder={t('onboarding.payment.optional')} />
                <FieldRow compact label={t('paymentMethods.iban')} value={draft.iban} onChangeText={(iban) => set({ iban: formatIban(iban) })} figures autoCapitalize="none" placeholder="AE07 0331 …" />
              </Section>
              {draft.iban.trim() !== '' && !ibanOk
                ? <T variant="footnote" tone="red" style={{ marginHorizontal: space.xxl, marginTop: space.sm }}>{t('onboarding.payment.ibanInvalid')}</T>
                : null}
              <Section title={t('onboarding.payment.instructions')}>
                <View style={{ padding: space.md }}>
                  <Field value={draft.instructions} onChangeText={(instructions) => set({ instructions })} multiline
                    placeholder={t('onboarding.payment.instructionsPlaceholder')} />
                </View>
              </Section>
              <Footer>
                <Button label={t('onboarding.continue')} variant="filled" full busy={busy} disabled={!paymentOk} onPress={() => { void savePayment(); }} />
              </Footer>
            </>
          ) : null}

          {step === 'units' ? (
            <>
              <View style={{ marginHorizontal: space.lg, marginTop: space.xl }}>
                <Segmented
                  options={[{ value: 'kg', label: t('onboarding.units.kg') }, { value: 'lb', label: t('onboarding.units.lb') }] as const}
                  value={prefs.units}
                  onChange={(units) => setPrefs({ units })}
                />
                <T variant="footnote" tone="label2" style={{ marginTop: space.sm, marginHorizontal: space.xs }}>{t('onboarding.units.hint')}</T>
              </View>
              <Footer>
                <Button label={t('onboarding.continue')} variant="filled" full onPress={() => { void advance(); }} />
              </Footer>
            </>
          ) : null}

          {step === 'client' ? (
            <>
              <Section footer={t('onboarding.client.offline')}>
                <FieldRow first label={t('onboarding.client.name')} value={draft.clientName} onChangeText={(clientName) => set({ clientName })} autoCapitalize="words" />
                <FieldRow label={t('onboarding.client.phone')} value={draft.clientPhone} onChangeText={(clientPhone) => set({ clientPhone })} keyboardType="phone-pad" figures autoCapitalize="none" />
              </Section>
              <T variant="footnote" tone="label2" weight="600" style={{ marginHorizontal: space.xl, marginTop: space.xl, marginBottom: space.sm }}>
                {t('onboarding.client.goal').toUpperCase()}
              </T>
              <KindGrid
                kinds={WIZARD_GOALS}
                value={WIZARD_GOALS.find((k) => k === draft.clientGoal) ?? null}
                onChange={(kind) => set({ clientGoal: draft.clientGoal === kind ? '' : kind })}
              />
              <T variant="footnote" tone="label2" style={{ marginHorizontal: space.xl, marginTop: space.sm }}>{t('onboarding.client.goalHint')}</T>
              <Card style={{ marginHorizontal: space.lg, marginTop: space.xl }}>
                <VStack gap={4}>
                  <T variant="headline">{t('onboarding.readyTitle')}</T>
                  <T variant="subhead" tone="label2">{t('onboarding.readyBody')}</T>
                </VStack>
              </Card>
              <Footer>
                <Button
                  label={draft.clientName.trim() ? t('onboarding.finishWithClient') : t('onboarding.finish')}
                  variant="filled" full busy={busy}
                  onPress={() => { void finish(); }}
                />
              </Footer>
            </>
          ) : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Footer({ children }: { children: React.ReactNode }) {
  return <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>{children}</View>;
}
