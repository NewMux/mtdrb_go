/** Pieces the money screens share: how it was paid, where an invoice stands, a share of a total. */

import React from 'react';
import { View } from 'react-native';

import type { PaymentInstrument } from '@/api/types';
import { isOverdue, type InvoiceRow } from '@/features/billing';
import type { I18n, TKey } from '@/i18n';
import { useT } from '@/i18n';
import { localDay } from '@/lib/day';
import { ChipBar, HStack, ListRow, ProgressBar, T, Tag, VStack } from './components';
import { money } from './format';
import type { IconName } from './icon';
import { space, type Hue } from './theme';

const INSTRUMENTS: PaymentInstrument[] = ['bank_transfer', 'cash', 'digital_wallet', 'cheque'];

export const instrumentOptions = ({ t }: Pick<I18n, 't'>) =>
  INSTRUMENTS.map((value) => ({ value, label: t(`instruments.${value}` as TKey) }));

export const instrumentLabel = ({ t }: Pick<I18n, 't'>, instrument: string): string =>
  (INSTRUMENTS as string[]).includes(instrument) ? t(`instruments.${instrument}` as TKey) : instrument;

export const instrumentIcon = (instrument: string): IconName =>
  instrument === 'cash' ? 'money' : instrument === 'bank_transfer' ? 'bank' : instrument === 'cheque' ? 'invoice' : 'wallet';

/** A category's name: ours are translated, the trainer's own are as they typed them. */
export function categoryLabel({ t }: Pick<I18n, 't'>, c: { slug: string; name: string; isSystem?: boolean }): string {
  const key = `expenses.categories.${c.slug}`;
  const ours = c.isSystem === false ? key : t(key as TKey);
  // A key nothing answers to comes back as itself.
  return ours === key ? c.name || t('expenses.categories.expense_other') : ours;
}

const STATUS_HUE: Record<string, Hue> = {
  draft: 'gray', issued: 'orange', partially_paid: 'orange', settled: 'green', void: 'gray',
};

export function InvoiceTag({ invoice }: { invoice: Pick<InvoiceRow, 'status' | 'dueDate'> }) {
  const { t } = useT();
  if (isOverdue(invoice, localDay())) return <Tag label={t('invoices.status.overdue')} hue="red" />;
  return <Tag label={t(`invoices.status.${invoice.status}` as TKey)} hue={STATUS_HUE[invoice.status] ?? 'gray'} />;
}

/** One line of a breakdown: its name, its amount, and its share of the whole as a bar. */
export function ShareRow({ label, minor, of, currency, hue = 'tint', first }: {
  label: string; minor: number; of: number; currency: string; hue?: Hue; first?: boolean;
}) {
  return (
    <View accessible accessibilityLabel={`${label}: ${money(minor, currency)}`}
      style={{ paddingHorizontal: space.lg, paddingTop: first ? space.md : space.sm, paddingBottom: space.sm, gap: 6 }}>
      <HStack justify="space-between" gap={space.md}>
        <T variant="subhead" lines={1} style={{ flex: 1 }}>{label}</T>
        <T variant="subhead" weight="600">{money(minor, currency)}</T>
      </HStack>
      <ProgressBar value={of > 0 ? minor / of : 0} hue={hue} height={5} />
    </View>
  );
}

/** Choosing how money moved, with a heading: used where a date and an amount are too. */
export function InstrumentPicker({ value, onChange }: { value: PaymentInstrument; onChange: (v: PaymentInstrument) => void }) {
  const i18n = useT();
  return <ChipBar options={instrumentOptions(i18n)} value={value} onChange={onChange} />;
}

/** An amount above its status, at the end of a row. */
export function AmountTag({ amount, tag }: { amount: string; tag?: React.ReactNode }) {
  return (
    <VStack gap={2} align="flex-end">
      <T variant="body" weight="600">{amount}</T>
      {tag}
    </VStack>
  );
}

/** "Show 50 more", under a list cut short to keep the page quick. */
export function MoreRow({ hidden, onPress }: { hidden: number; onPress: () => void }) {
  const { t } = useT();
  if (hidden <= 0) return null;
  return <ListRow title={t('table.showMore', { count: hidden })} titleTone="tint" accessory="none" onPress={onPress} />;
}
