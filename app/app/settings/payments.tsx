/** How clients pay: the methods, terms and note every new invoice carries. */

import React, { useState } from 'react';
import { useRouter } from 'expo-router';

import type { SettingsPatch } from '@/api/account';
import { formatIban } from '@/features/onboarding';
import { paymentMethods, type PaymentKind, type PaymentMethodRow, type PracticeProfile } from '@/features/settings';
import { useT, type I18n } from '@/i18n';
import { useQuery } from '@/state/app';
import { EmptyState, Field, FieldRow, IconTile, ListRow, Section, T, Tag } from '@/ui/components';
import type { IconName } from '@/ui/icon';
import { PracticePage, SaveBar, useSaveSettings } from '@/ui/settings';
import { normaliseNumber } from '@/ui/format';
import { space, type Hue } from '@/ui/theme';

export default function PaymentsScreen() {
  return <PracticePage>{(start, _, canEdit) => <PaymentsForm start={start} canEdit={canEdit} />}</PracticePage>;
}

const KIND_ICON: Record<PaymentKind, { icon: IconName; hue: Hue }> = {
  bank_transfer: { icon: 'bank', hue: 'teal' },
  digital_wallet: { icon: 'phone', hue: 'purple' },
  cash: { icon: 'money', hue: 'green' },
  cheque: { icon: 'invoice', hue: 'orange' },
  other: { icon: 'wallet', hue: 'gray' },
};

/** The one line that tells two methods apart. */
function summary(method: PaymentMethodRow, { t }: Pick<I18n, 't'>): string {
  const d = method.details ?? {};
  if (d.iban) return formatIban(d.iban);
  return d.account_number || d.handle || t(`paymentMethods.kinds.${method.kind === 'other' ? 'another' : method.kind}`);
}

function PaymentsForm({ start, canEdit }: { start: PracticeProfile; canEdit: boolean }) {
  const i18n = useT();
  const { t } = i18n;
  const router = useRouter();
  const form = useSaveSettings();
  const methods = useQuery((db) => paymentMethods(db), []);

  const [due, setDue] = useState(start.invoiceDueDays === null ? '' : String(start.invoiceDueDays));
  const [note, setNote] = useState(start.invoiceNote);
  const dueText = normaliseNumber(due);
  const dueDays = dueText === '' ? null : Number(dueText);
  const dueOk = dueDays === null || (/^\d{1,3}$/.test(dueText) && dueDays <= 365);

  const patch: SettingsPatch = {};
  if (dueDays !== start.invoiceDueDays) patch.invoice_due_days = dueDays;
  if (note.trim() !== start.invoiceNote) patch.invoice_note = note.trim();

  const list = methods.data ?? [];
  return (
    <>
      <Section footer={list.length > 0 ? t('paymentMethods.intro') : undefined}>
        {methods.data && list.length === 0
          ? <EmptyState icon="bank" hue="teal" title={t('paymentMethods.none')} message={t('paymentMethods.noneBody')} />
          : null}
        {list.map((method, i) => (
          <ListRow
            key={method.id}
            first={i === 0}
            leading={<IconTile {...KIND_ICON[method.kind]} />}
            title={method.label}
            subtitle={summary(method, i18n)}
            trailing={method.isDefault ? <Tag label={t('paymentMethods.main')} hue="green" /> : undefined}
            accessory="chevron"
            onPress={() => router.push({ pathname: '/settings/payment-method', params: { id: method.id } })}
          />
        ))}
        {canEdit ? (
          <ListRow first={list.length === 0 && !methods.data} icon="plus" hue="tint" title={t('paymentMethods.add')} titleTone="tint" accessory="none" onPress={() => router.push('/settings/payment-method')} />
        ) : null}
      </Section>

      <Section title={t('paymentMethods.onInvoices')} footer={t('paymentMethods.dueDaysHint')}>
        <FieldRow first label={t('paymentMethods.dueDays')} value={due} onChangeText={setDue} keyboardType="number-pad" autoCapitalize="none"
          placeholder={t('paymentMethods.dueDaysPlaceholder')} suffix={dueText === '' ? undefined : t('paymentMethods.days')} />
      </Section>
      {dueOk ? null : <T variant="footnote" tone="red" style={{ marginHorizontal: space.xxl, marginTop: space.sm }}>{t('paymentMethods.dueDaysInvalid')}</T>}

      <Section title={t('paymentMethods.invoiceNote')} plain>
        <Field value={note} onChangeText={(v) => setNote(v.slice(0, 1000))} multiline placeholder={t('paymentMethods.notePlaceholder')} />
      </Section>

      <SaveBar form={form} hidden={!canEdit} disabled={!dueOk || Object.keys(patch).length === 0} onSave={() => { void form.save(patch); }} />
    </>
  );
}
