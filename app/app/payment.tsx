/**
 * Recording money that arrived — Journey B's second half.
 *
 * Prefilled with the balance, because that is what a client almost always
 * pays, and typing it again is a chance to mistype it. CoachPulse processes
 * no cards; this records that money turned up somewhere else.
 *
 * The invoice is not marked settled here: whether it settles is the server's
 * call (see the Business tab). The sheet says so rather than implying it.
 */

import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { recordPayment } from '@/features/actions';
import { invoiceById } from '@/features/queries';
import type { PaymentInstrument } from '@/api/types';
import { useT } from '@/i18n';
import { localDay, parseDay } from '@/lib/day';
import { useApp, useQuery } from '@/state/app';
import { instrumentOptions } from '@/ui/business';
import { Body, Button, Card, FieldRow, HStack, Section, Segmented, T, tap, VStack } from '@/ui/components';
import { DateRow } from '@/ui/date-picker';
import { money, moneyInput, parseMoney } from '@/ui/format';
import { space } from '@/ui/theme';

export default function PaymentScreen() {
  const { invoice: invoiceId } = useLocalSearchParams<{ invoice: string }>();
  const { db, account, touch, syncNow } = useApp();
  const router = useRouter();
  const i18n = useT();
  const { t, due } = i18n;
  const invoice = useQuery((d) => invoiceById(d, invoiceId), [invoiceId]);

  const [amount, setAmount] = useState('');
  const [instrument, setInstrument] = useState<PaymentInstrument>('bank_transfer');
  const [reference, setReference] = useState('');
  const [receivedOn, setReceivedOn] = useState(localDay());
  const [busy, setBusy] = useState(false);

  const inv = invoice.data;
  const currency = inv?.currency || account?.currency || 'EUR';
  const balance = inv ? inv.totalMinor - inv.paidMinor : 0;

  // In the currency's own precision: "12.500" for a dinar balance, so the
  // prefilled figure parses back to exactly what is owed.
  useEffect(() => { if (inv) setAmount(moneyInput(balance, currency)); }, [inv?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const minor = parseMoney(amount, currency);

  const save = async () => {
    if (!db || !inv || minor === null || minor <= 0) return;
    setBusy(true);
    try {
      await recordPayment(db, inv.id, minor, instrument, {
        currency, reference: reference.trim(), receivedOn: parseDay(receivedOn),
      });
    } finally {
      setBusy(false);
    }
    tap('success');
    touch();
    void syncNow();
    router.back();
  };

  if (!inv) return <Body><T variant="body" tone="label2" align="center">{invoice.loading ? t('paymentsList.loading') : t('invoices.notFound')}</T></Body>;

  return (
    <Body keyboard>
      <View style={{ paddingHorizontal: space.lg }}>
        <Card>
          <HStack justify="space-between" align="flex-start">
            <VStack gap={2}>
              <T variant="headline">{inv.clientName}</T>
              <T variant="subhead" tone="label2">{[inv.number, due(inv.dueDate)].filter(Boolean).join(' · ')}</T>
            </VStack>
            <VStack gap={0} align="flex-end">
              <T variant="metricSmall">{money(balance, currency)}</T>
              <T variant="footnote" tone="label2">{t('paymentsList.outstanding')}</T>
            </VStack>
          </HStack>
        </Card>
      </View>

      <Section title={t('paymentsList.received')}>
        <FieldRow first label={t('expenses.amount')} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" suffix={currency} />
        <FieldRow label={t('money.reference')} value={reference} onChangeText={setReference} placeholder={t('money.referencePlaceholder')} />
        <DateRow label={t('paymentsList.receivedOn')} value={receivedOn} max={localDay()} onChange={(d) => { if (d) setReceivedOn(d); }} />
      </Section>

      <Section title={t('paymentsList.how')} plain footer={t('money.notIncome')}>
        <Segmented options={instrumentOptions(i18n)} value={instrument} onChange={setInstrument} />
      </Section>

      <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>
        <Button
          label={minor && minor > 0 ? t('paymentsList.recordAmount', { amount: money(minor, currency) }) : t('invoices.record')}
          variant="filled" full busy={busy}
          disabled={minor === null || minor <= 0}
          onPress={() => { void save(); }}
        />
        {minor !== null && minor > balance ? (
          <T variant="footnote" tone="orange" align="center" style={{ marginTop: space.sm }}>
            {t('paymentsList.tooMuch')}
          </T>
        ) : null}
      </View>
    </Body>
  );
}
