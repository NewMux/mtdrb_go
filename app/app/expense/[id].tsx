/** One expense: what it was, its receipt, and voiding it if it was a mistake. */

import React, { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { describeError } from '@/api/describe';
import { attachReceipt, expenseById, voidExpense } from '@/features/expenses';
import { receiptUrl } from '@/features/receipts';
import { useT } from '@/i18n';
import { openOutside } from '@/lib/send-message';
import { DEMO, useApp, useQuery } from '@/state/app';
import { categoryLabel, instrumentLabel } from '@/ui/business';
import { Banner, Body, Button, Card, EmptyState, HStack, ListRow, Section, T, Tag, tap } from '@/ui/components';
import { money } from '@/ui/format';
import { ReceiptSheet, useReceiptUpload } from '@/ui/receipt';
import { ActionSheet } from '@/ui/sheet';
import { space } from '@/ui/theme';

export default function ExpenseScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { api, db, account, touch, syncNow } = useApp();
  const i18n = useT();
  const { t, date } = i18n;
  const router = useRouter();
  const expense = useQuery((d) => expenseById(d, id), [id]);
  useFocusEffect(useCallback(() => { expense.reload(); }, [expense.reload]));

  const [choosing, setChoosing] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const file = useCallback(async (mediaId: string | null) => {
    if (!db) return;
    await attachReceipt(db, api, id, mediaId);
    tap('success');
    touch();
  }, [db, api, id, touch]);
  const upload = useReceiptUpload(file);

  const e = expense.data;
  if (!e) return <Body>{expense.loading ? null : <EmptyState icon="receipt" hue="gray" title={t('expenses.notFound')} />}</Body>;
  const currency = e.currency || account?.currency || 'EUR';

  const attempt = async (work: () => Promise<void>) => {
    setNote(null);
    try { await work(); } catch (cause) { setNote(describeError(cause, i18n)); }
  };
  const view = () => attempt(async () => {
    const url = await receiptUrl(api, e.receiptMediaId!);
    if (url) await openOutside(url); else setNote(t('expenses.receiptGone'));
  });
  const voidIt = () => attempt(async () => {
    if (!db) return;
    await voidExpense(db, e.id, t('expenses.voidReason'));
    tap('success');
    touch();
    void syncNow();
  });

  return (
    <>
      <Body>
        <Card style={{ marginHorizontal: space.lg }}>
          <HStack justify="space-between" align="flex-start">
            <T variant="metric">{money(e.amountMinor, currency)}</T>
            {e.voidedAt ? <Tag label={t('expenses.voided')} /> : null}
          </HStack>
          <T variant="subhead" tone="label2">{e.vendor || categoryLabel(i18n, { slug: e.category, name: e.categoryName, isSystem: e.isSystem })}</T>
        </Card>
        <View style={{ marginHorizontal: space.lg, gap: space.md, marginTop: space.lg }}>
          {e.standing === 'refused' ? (
            <Banner tone="red" title={t('expenses.refused')} message={t('expenses.refusedBody')} action={t('settings.syncRow')} onAction={() => router.push('/sync')} />
          ) : e.standing === 'waiting' && !DEMO ? <Banner tone="gray" icon="sync" message={t('expenses.waiting')} /> : null}
          {note ?? upload.problem ? <Banner tone="orange" message={(note ?? upload.problem)!} /> : null}
        </View>

        <Section>
          <ListRow first title={t('expenses.category')} value={categoryLabel(i18n, { slug: e.category, name: e.categoryName, isSystem: e.isSystem })} />
          <ListRow title={t('expenses.spentOn')} value={date(e.spentOn, 'dayMonth')} />
          <ListRow title={t('expenses.paidWith')} value={instrumentLabel(i18n, e.instrument)} />
          {e.notes ? <ListRow title={e.notes} subtitle={t('expenses.notes')} lines={6} /> : null}
          {e.voidReason ? <ListRow title={t('expenses.voided')} value={e.voidReason} /> : null}
        </Section>

        <Section title={t('expenses.receipt')} footer={e.standing && !DEMO ? t('expenses.receiptAfterSync') : undefined}>
          {e.receiptMediaId ? <ListRow first icon="receipt" hue="indigo" title={t('expenses.viewReceipt')} onPress={() => { void view(); }} /> : null}
          {e.standing && !DEMO ? (e.receiptMediaId ? null : <ListRow first title={t('expenses.addReceipt')} titleTone="label2" />) : (
            <ListRow first={!e.receiptMediaId} icon="photo" hue="indigo" accessory="none"
              title={upload.uploading ? t('expenses.uploading') : e.receiptMediaId ? t('expenses.replaceReceipt') : t('expenses.addReceipt')}
              onPress={upload.uploading ? undefined : () => setChoosing(true)} />
          )}
          {e.receiptMediaId && !e.standing ? (
            <ListRow icon="trash" hue="red" title={t('expenses.removeReceipt')} destructive accessory="none" onPress={() => { void attempt(() => file(null)); }} />
          ) : null}
        </Section>

        {e.voidedAt || e.standing === 'refused' ? null : (
          <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.sm }}>
            <Button label={t('expenses.voidAction')} variant="destructive" full onPress={() => setVoiding(true)} />
            <T variant="footnote" tone="label2" align="center">{t('expenses.immutable')}</T>
          </View>
        )}
      </Body>
      <ReceiptSheet visible={choosing} onClose={() => setChoosing(false)} take={upload.take} />
      <ActionSheet
        visible={voiding}
        title={t('expenses.voidTitle')}
        message={t('expenses.voidBody')}
        onClose={() => setVoiding(false)}
        actions={[{ label: t('expenses.voidAction'), icon: 'closeCircle', destructive: true, onPress: () => { void voidIt(); } }]}
      />
    </>
  );
}
