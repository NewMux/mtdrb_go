/** One way to be paid: added, changed or removed, with or without signal. */

import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { describeError } from '@/api/describe';
import { formatIban, validIban } from '@/features/onboarding';
import {
  archivePaymentMethod, PAYMENT_KINDS, paymentMethods, savePaymentMethod, type PaymentKind, type PaymentMethodRow,
} from '@/features/settings';
import { useT } from '@/i18n';
import { useApp, useQuery } from '@/state/app';
import { Banner, Body, Button, ChipBar, Field, FieldRow, Section, T, tap, ToggleRow } from '@/ui/components';
import { latinDigits } from '@/ui/format';
import { useIsOwner } from '@/ui/settings';
import { ActionSheet } from '@/ui/sheet';
import { space } from '@/ui/theme';

export default function PaymentMethodScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const methods = useQuery((db) => paymentMethods(db), []);
  const canEdit = useIsOwner();
  const i18n = useT();
  const { t } = i18n;
  if (!methods.data) return <Body><View /></Body>;
  if (!canEdit) return <Body><Banner message={t('settings.readOnly')} tone="gray" icon="lock" style={{ marginHorizontal: space.lg }} /></Body>;
  return <MethodForm method={methods.data.find((m) => m.id === id)} only={methods.data.length === 0} />;
}

function MethodForm({ method, only }: { method?: PaymentMethodRow; only: boolean }) {
  const { db, account, touch, syncNow } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const router = useRouter();

  const [kind, setKind] = useState<PaymentKind>(method?.kind ?? 'bank_transfer');
  const kindLabel = (k: PaymentKind) => t(`paymentMethods.kinds.${k === 'other' ? 'another' : k}`);
  const [label, setLabel] = useState(method?.label ?? '');
  const [details, setDetails] = useState(method
    ? { ...method.details, iban: formatIban(method.details?.iban ?? '') }
    : { account_holder: account?.display_name ?? '' } as PaymentMethodRow['details']);
  const [note, setNote] = useState(method?.instructions ?? '');
  // The first method is the main one: an invoice needs a way to be paid.
  const [main, setMain] = useState(method?.isDefault ?? only);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const d = details ?? {};
  const set = (patch: Partial<NonNullable<typeof details>>) => setDetails({ ...d, ...patch });
  const filled = (v?: string) => (v ?? '').trim() !== '';
  const ibanOk = !filled(d.iban) || validIban(d.iban!);
  const missing = kind === 'bank_transfer' && !filled(d.iban) && !filled(d.account_number) ? t('paymentMethods.needsNumber')
    : kind === 'digital_wallet' && !filled(d.handle) ? t('paymentMethods.needsHandle') : null;

  /** Only the details this kind uses: a card changed to cash keeps no IBAN. */
  const relevant = (): PaymentMethodRow['details'] => {
    if (kind === 'bank_transfer') return { ...d, handle: '' };
    if (kind === 'digital_wallet') return { account_holder: d.account_holder, handle: d.handle };
    if (kind === 'cheque') return { account_holder: d.account_holder };
    return {};
  };

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      tap('success');
      touch();
      void syncNow();
      router.back();
    } catch (cause) {
      setError(describeError(cause, i18n));
      setBusy(false);
    }
  };
  const save = () => run(() => savePaymentMethod(db!, {
    id: method?.id, kind, label: label.trim() || (kind === 'bank_transfer' && filled(d.bank_name) ? d.bank_name!.trim() : kindLabel(kind)),
    details: relevant(), instructions: note, isDefault: main,
  }));

  const optional = t('paymentMethods.optional');
  return (
    <>
      <Stack.Screen options={{ title: method ? method.label : t('paymentMethods.add') }} />
      <Body keyboard>
        <ChipBar options={PAYMENT_KINDS.map((k) => ({ value: k, label: kindLabel(k) }))} value={kind} onChange={setKind} />

        <Section footer={missing ?? t('paymentMethods.labelHint')}>
          <FieldRow first label={t('paymentMethods.label')} value={label} onChangeText={setLabel} autoCapitalize="words"
            placeholder={kind === 'bank_transfer' && filled(d.bank_name) ? d.bank_name : kindLabel(kind)} />
          {kind === 'bank_transfer' || kind === 'digital_wallet' || kind === 'cheque' ? (
            <FieldRow label={t('paymentMethods.holder')} value={d.account_holder ?? ''} onChangeText={(account_holder) => set({ account_holder })} autoCapitalize="words" />
          ) : null}
          {kind === 'bank_transfer' ? (
            <>
              <FieldRow label={t('paymentMethods.bank')} value={d.bank_name ?? ''} onChangeText={(bank_name) => set({ bank_name })} autoCapitalize="words" placeholder={optional} />
              <FieldRow label={t('paymentMethods.iban')} compact value={d.iban ?? ''} onChangeText={(iban) => set({ iban: formatIban(iban) })} figures autoCapitalize="none" />
              <FieldRow label={t('paymentMethods.swift')} value={d.swift_bic ?? ''} onChangeText={(v) => set({ swift_bic: v.toUpperCase() })} autoCapitalize="none" placeholder={optional} />
              <FieldRow label={t('paymentMethods.account')} value={d.account_number ?? ''} onChangeText={(account_number) => set({ account_number: latinDigits(account_number) })} autoCapitalize="none" placeholder={optional} />
              <FieldRow label={t('paymentMethods.routing')} value={d.routing_number ?? ''} onChangeText={(routing_number) => set({ routing_number: latinDigits(routing_number) })} autoCapitalize="none" placeholder={optional} />
            </>
          ) : null}
          {kind === 'digital_wallet' ? (
            <FieldRow label={t('paymentMethods.handle')} value={d.handle ?? ''} onChangeText={(handle) => set({ handle })} autoCapitalize="none" placeholder={t('paymentMethods.handlePlaceholder')} />
          ) : null}
        </Section>
        {ibanOk ? null : <T variant="footnote" tone="red" style={{ marginHorizontal: space.xxl, marginTop: space.sm }}>{t('onboarding.payment.ibanInvalid')}</T>}

        <Section title={t('paymentMethods.note')} plain>
          <Field value={note} onChangeText={setNote} multiline placeholder={t('paymentMethods.notePlaceholder')} />
        </Section>

        <Section>
          <ToggleRow first title={t('paymentMethods.makeMain')} subtitle={t('paymentMethods.makeMainHint')} value={main} onChange={setMain} />
        </Section>

        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
          {error ? <Banner tone="red" message={error} /> : null}
          <Button label={t('paymentMethods.save')} variant="filled" full busy={busy} disabled={!!missing || !ibanOk} onPress={() => { void save(); }} />
          {method ? <Button label={t('paymentMethods.remove')} variant="destructive" full disabled={busy} onPress={() => setRemoving(true)} /> : null}
        </View>
      </Body>
      <ActionSheet
        visible={removing}
        title={method ? t('paymentMethods.removeTitle', { name: method.label }) : undefined}
        message={t('paymentMethods.removeBody')}
        onClose={() => setRemoving(false)}
        actions={method ? [{ label: t('paymentMethods.remove'), icon: 'trash', destructive: true, onPress: () => { void run(() => archivePaymentMethod(db!, method.id)); } }] : []}
      />
    </>
  );
}
