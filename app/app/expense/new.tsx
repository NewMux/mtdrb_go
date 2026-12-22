/**
 * Writing down money spent.
 *
 * Works in a car park with no signal: the expense is on the device at once
 * and posts itself later. Only the receipt's photograph has to wait, because
 * its bytes go straight to storage; it can be added to the expense afterwards.
 */

import React, { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';

import { NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import type { PaymentInstrument } from '@/api/types';
import { addCategory, expenseCategories, latestExpenseDay, recordExpense } from '@/features/expenses';
import { useT } from '@/i18n';
import { DEMO, useApp, useQuery } from '@/state/app';
import { categoryLabel, InstrumentPicker } from '@/ui/business';
import { Banner, Body, Button, ChipBar, FieldRow, ListRow, Section, tap, T } from '@/ui/components';
import { DateRow } from '@/ui/date-picker';
import { money, parseMoney } from '@/ui/format';
import { ReceiptSheet, useReceiptUpload } from '@/ui/receipt';
import { space } from '@/ui/theme';

const NEW = '__new';

export default function NewExpenseScreen() {
  const { api, db, account, touch, syncNow } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const router = useRouter();
  const currency = account?.currency ?? 'EUR';
  const categories = useQuery((d) => expenseCategories(d), []);

  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [instrument, setInstrument] = useState<PaymentInstrument>('bank_transfer');
  const [spentOn, setSpentOn] = useState(latestExpenseDay());
  const [vendor, setVendor] = useState('');
  const [notes, setNotes] = useState('');
  const [receipt, setReceipt] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const upload = useReceiptUpload(setReceipt);

  const minor = parseMoney(amount, currency);
  const list = categories.data ?? [];

  const makeCategory = async () => {
    if (!db || newName.trim() === '') return;
    setError(null);
    setBusy(true);
    try {
      setCategory(await addCategory(db, DEMO ? null : api, newName));
      setNewName('');
      touch();
    } catch (cause) {
      setError(cause instanceof NetworkError ? t('errors.offline') : describeError(cause, i18n));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!db || minor === null || minor <= 0 || !category || category === NEW) return;
    setBusy(true);
    try {
      await recordExpense(db, { amountMinor: minor, currency, category, instrument, spentOn, vendor, notes, receiptMediaId: receipt });
      tap('success');
      touch();
      void syncNow();
      router.back();
    } catch (cause) {
      setError(describeError(cause, i18n));
      setBusy(false);
    }
  };

  return (
    <>
      <Body keyboard>
        <Section>
          <FieldRow first label={t('expenses.amount')} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" suffix={currency} placeholder="0" />
          <FieldRow label={t('expenses.vendor')} value={vendor} onChangeText={setVendor} placeholder={t('expenses.vendorPlaceholder')} />
          <DateRow label={t('expenses.spentOn')} value={spentOn} max={latestExpenseDay()} onChange={(d) => { if (d) setSpentOn(d); }} />
        </Section>

        <Heading text={t('expenses.category')} />
        {categories.data && list.length === 0 ? (
          <Banner tone="gray" icon="sync" message={t('expenses.waitingCategories')} style={{ marginHorizontal: space.lg }} />
        ) : (
          <ChipBar
            options={[
              ...list.map((c) => ({ value: c.slug, label: categoryLabel(i18n, c) })),
              { value: NEW, label: `+ ${t('expenses.newCategory')}` },
            ]}
            value={category ?? ''}
            onChange={setCategory}
          />
        )}
        {category === NEW ? (
          <View>
            <Section>
              <FieldRow first label={t('expenses.categoryName')} value={newName} onChangeText={setNewName} placeholder={t('expenses.categoryPlaceholder')} />
            </Section>
            <View style={{ paddingHorizontal: space.lg, marginTop: space.md }}>
              <Button label={t('expenses.addCategory')} variant="tinted" full busy={busy} disabled={newName.trim() === ''} onPress={() => { void makeCategory(); }} />
            </View>
          </View>
        ) : null}

        <Heading text={t('expenses.paidWith')} />
        <InstrumentPicker value={instrument} onChange={setInstrument} />

        <Section>
          <FieldRow first label={t('expenses.notes')} value={notes} onChangeText={setNotes} placeholder={t('expenses.notesPlaceholder')} />
          <ListRow icon="photo" hue="indigo" accessory={receipt ? 'check' : 'none'}
            title={upload.uploading ? t('expenses.uploading') : receipt ? t('expenses.receiptAttached') : t('expenses.addReceipt')}
            onPress={upload.uploading ? undefined : () => setChoosing(true)} />
        </Section>

        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
          {upload.problem ? <Banner tone="orange" message={upload.problem} /> : null}
          {error ? <Banner tone="red" message={error} /> : null}
          <Button
            label={minor && minor > 0 ? t('expenses.saveAmount', { amount: money(minor, currency) }) : t('expenses.save')}
            variant="filled" full busy={busy && category !== NEW}
            disabled={minor === null || minor <= 0 || !category || category === NEW || upload.uploading}
            onPress={() => { void save(); }}
          />
          <T variant="footnote" tone="label2" align="center">{t('expenses.immutable')}</T>
        </View>
      </Body>
      <ReceiptSheet visible={choosing} onClose={() => setChoosing(false)} take={upload.take} />
    </>
  );
}

function Heading({ text }: { text: string }) {
  return (
    <T variant="footnote" tone="label2" weight="600" style={{ marginHorizontal: space.xl, marginTop: space.xl, marginBottom: space.sm }}>
      {text.toUpperCase()}
    </T>
  );
}
