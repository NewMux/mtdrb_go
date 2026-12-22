/**
 * One invoice: where it stands, what was sold, what has been paid.
 *
 * Reading it works offline, from this device's copy. Issuing, voiding and
 * making a link do not: each changes a document the client may already hold,
 * so only the server does it, and the screen says so when there is no signal.
 */

import React, { useCallback, useState } from 'react';
import { Share, View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import type { Invoice, InvoiceLine } from '@/api/types';
import { reversePayment } from '@/features/actions';
import { invoiceDetail, isOpen, issueDraft, shareInvoice, voidInvoice, type InvoicePayment } from '@/features/billing';
import { markInvoiceShared } from '@/features/onboarding';
import { ltr, useT } from '@/i18n';
import { cancelled } from '@/lib/attempt';
import { DEMO, useApp, useQuery, useRemote } from '@/state/app';
import { useAttempt } from '@/state/notice';
import { AmountTag, instrumentIcon, instrumentLabel, InvoiceTag } from '@/ui/business';
import { Avatar, Banner, Body, Button, Card, EmptyState, HStack, ListRow, ProgressBar, Section, T, Tag, tap, VStack } from '@/ui/components';
import { money, ratePercent } from '@/ui/format';
import { ActionSheet } from '@/ui/sheet';
import { space } from '@/ui/theme';

export default function InvoiceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { api, db, account, sync, touch, syncNow } = useApp();
  const i18n = useT();
  const { t, date, due, number } = i18n;
  const router = useRouter();

  const invoice = useQuery((d) => invoiceDetail(d, id), [id]);
  // The lines are not on the device; the packs they created are.
  const lines = useRemote<InvoiceLine[] | null>(async (a) => (await a.get<Invoice>(`/v1/invoices/${id}`)).lines ?? [], null);
  useFocusEffect(useCallback(() => { invoice.reload(); }, [invoice.reload]));

  const [busy, setBusy] = useState<'share' | 'void' | 'issue' | 'delete' | null>(null);
  const [note, setNote] = useState<{ from: 'share' | 'void' | 'issue' | 'delete'; message: string } | null>(null);
  const attempt = useAttempt();
  const [voiding, setVoiding] = useState(false);
  const [reversing, setReversing] = useState<InvoicePayment | null>(null);

  const inv = invoice.data;
  if (!inv) {
    return <Body>{invoice.loading ? null : <EmptyState icon="invoice" hue="gray" title={t('invoices.notFound')} message={t('invoices.notFoundBody')} />}</Body>;
  }
  const currency = inv.currency || account?.currency || 'EUR';
  const open = isOpen(inv);
  const draft = inv.status === 'draft';
  const balance = inv.totalMinor - inv.paidMinor;

  /** Something only the server may do, then a pull so this device agrees. */
  const online = async (what: NonNullable<typeof busy>, work: () => Promise<void>) => {
    if (DEMO) { setNote({ from: what, message: t('demo.readOnly') }); return; }
    setBusy(what);
    setNote(null);
    try {
      await work();
      tap('success');
    } catch (cause) {
      if (!cancelled(cause)) setNote({ from: what, message: cause instanceof NetworkError ? t('invoices.offline') : describeError(cause, i18n) });
    } finally {
      setBusy(null);
    }
  };
  const refresh = async () => { await syncNow(); touch(); };

  const share = () => online('share', async () => {
    const link = await shareInvoice(api, inv.id);
    const result = await Share.share({
      message: t('sellPackage.shareMessage', { number: inv.number ?? '', url: link.url }), url: link.url,
    });
    if (db && result.action !== Share.dismissedAction) { await markInvoiceShared(db); touch(); }
  });

  const reverse = (p: InvoicePayment) => attempt(async () => {
    if (!db) return;
    await reversePayment(db, p.id, t('invoices.reverseReason'));
    tap('success');
    touch();
    void syncNow();
  });

  return (
    <>
      <Stack.Screen options={{ title: inv.number ?? t('invoices.title') }} />
      <Body refreshing={sync.running} onRefresh={() => { void syncNow(); lines.reload(); }}>
        <Card style={{ marginHorizontal: space.lg }}>
          <HStack justify="space-between" align="flex-start">
            <VStack gap={2} style={{ flex: 1 }}>
              <T variant="footnote" weight="600" tone="label2">{open ? t('invoices.toCollect') : t('invoices.total')}</T>
              <T variant="metric">{money(open ? balance : inv.totalMinor, currency)}</T>
            </VStack>
            <InvoiceTag invoice={inv} />
          </HStack>
          {inv.paidMinor > 0 && open ? (
            <View style={{ marginTop: space.md, gap: 6 }}>
              <ProgressBar value={inv.paidMinor / inv.totalMinor} hue="green" />
              <T variant="footnote" tone="label2">{t('invoices.paidSoFar', { paid: money(inv.paidMinor, currency), total: money(inv.totalMinor, currency) })}</T>
            </View>
          ) : null}
        </Card>

        <View style={{ marginHorizontal: space.lg, gap: space.md, marginTop: inv.waitingMinor > 0 || draft ? space.lg : 0 }}>
          {draft ? <Banner tone="orange" message={t(inv.recurringId ? 'invoices.readyBody' : 'invoices.draftBody')} /> : null}
          {inv.waitingMinor > 0 ? <Banner tone="gray" icon="sync" message={t('invoices.waiting', { amount: money(inv.waitingMinor, currency) })} /> : null}
        </View>

        <Section>
          <ListRow first leading={<Avatar name={inv.clientName} size={36} />} title={inv.clientName}
            onPress={() => router.push({ pathname: '/client/[id]', params: { id: inv.clientId } })} />
          {inv.issueDate ? <ListRow title={t('invoices.issuedOn')} value={date(inv.issueDate, 'dayMonth')} /> : null}
          {inv.status === 'void' ? (
            inv.voidedAt ? <ListRow title={t('invoices.voidedOn')} value={date(inv.voidedAt, 'dayMonth')} /> : null
          ) : (
            <ListRow title={t('invoices.dueOn')} subtitle={open ? due(inv.dueDate) || undefined : undefined}
              value={inv.dueDate ? date(inv.dueDate, 'dayMonth') : t('invoices.noDue')} />
          )}
          {inv.recurringId ? (
            <ListRow icon="repeat" hue="indigo" title={t('invoices.repeats')}
              onPress={() => router.push({ pathname: '/recurring/edit', params: { id: inv.recurringId! } })} />
          ) : null}
        </Section>

        {/* A paid invoice is still sent: it is the client's receipt. */}
        {open || inv.status === 'settled' ? (
          <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
            {open ? (
              <Button label={t('invoices.record')} icon="money" variant="filled" full
                onPress={() => router.push({ pathname: '/payment', params: { invoice: inv.id } })} />
            ) : null}
            <Button label={t('invoices.share')} icon="share" variant="tinted" full busy={busy === 'share'} onPress={() => { void share(); }} />
            {note?.from === 'share' ? <Banner tone="orange" message={note.message} /> : null}
            <T variant="footnote" tone="label2" align="center">{t('invoices.shareHint')}</T>
          </View>
        ) : null}
        {draft ? (
          <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
            {note ? <Banner tone="orange" message={note.message} /> : null}
            <Button label={t('invoices.issueNow')} icon="invoice" variant="filled" full busy={busy === 'issue'}
              onPress={() => { void online('issue', async () => { await issueDraft(api, inv.id); await refresh(); }); }} />
            <Button label={t('invoices.deleteDraft')} variant="destructive" full busy={busy === 'delete'}
              onPress={() => { void online('delete', async () => { await api.delete(`/v1/invoices/${inv.id}`); await refresh(); router.back(); }); }} />
          </View>
        ) : null}

        <Section title={t('invoices.items')}>
          {(lines.data ?? []).length > 0 ? (lines.data ?? []).map((l, i) => (
            <ListRow key={l.id ?? i} first={i === 0} title={l.description} lines={2}
              subtitle={t('invoices.itemLine', { count: l.quantity, price: money(l.unit_price_minor, currency) })}
              value={money(l.quantity * l.unit_price_minor, currency)} valueTone="label" />
          )) : inv.packs.length > 0 ? inv.packs.map((p, i) => (
            <ListRow key={i} first={i === 0} title={p.name} lines={2}
              subtitle={inv.status === 'void' ? undefined : t('invoices.packLeft', { remaining: p.remaining, total: p.credits })} />
          )) : (
            <ListRow first title={lines.loading ? t('common.loading') : t('invoices.itemsOffline')} titleTone="label2" lines={3} />
          )}
        </Section>

        {/* As frozen at issue, so it is the same here and on the client's copy. */}
        {inv.vatMinor !== null && inv.netMinor !== null ? (
          <Section>
            <ListRow first title={t('invoices.net')} value={money(inv.netMinor, currency)} valueTone="label" />
            <ListRow title={t('invoices.vat', { rate: ratePercent(inv.vatRateBp ?? 0, number) })} value={money(inv.vatMinor, currency)} valueTone="label" />
            <ListRow title={t('invoices.total')} value={money(inv.totalMinor, currency)} valueTone="label" />
            {inv.vatNumber ? <ListRow title={t('invoices.vatNumber')} value={ltr(inv.vatNumber)} /> : null}
          </Section>
        ) : null}

        {draft || inv.status === 'void' ? null : (
          <Section title={t('invoices.payments')}>
            {inv.payments.length === 0 ? <ListRow first title={t('invoices.noPayments')} titleTone="label2" /> : inv.payments.map((p, i) => (
              <ListRow
                key={p.id}
                first={i === 0}
                icon={instrumentIcon(p.instrument)}
                hue={p.reversed ? 'gray' : 'green'}
                title={instrumentLabel(i18n, p.instrument)}
                titleTone={p.reversed ? 'label2' : undefined}
                subtitle={[date(p.receivedOn, 'short'), p.reference].filter(Boolean).join(' · ')}
                trailing={<AmountTag amount={money(p.amountMinor, currency)} tag={p.reversed ? <Tag label={t('invoices.reversed')} /> : null} />}
                onPress={p.reversed ? undefined : () => setReversing(p)}
              />
            ))}
          </Section>
        )}

        {open ? (
          <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.sm }}>
            {note?.from === 'void' ? <Banner tone="orange" message={note.message} /> : null}
            <Button label={t('invoices.voidAction')} variant="destructive" full busy={busy === 'void'} disabled={inv.paidMinor > 0 || inv.waitingMinor > 0}
              onPress={() => setVoiding(true)} />
            {inv.paidMinor > 0 || inv.waitingMinor > 0
              ? <T variant="footnote" tone="label2" align="center">{t('invoices.voidPaid')}</T> : null}
          </View>
        ) : null}
      </Body>

      <ActionSheet
        visible={voiding}
        title={t('invoices.voidTitle', { number: inv.number ?? '' })}
        message={t('invoices.voidBody')}
        onClose={() => setVoiding(false)}
        actions={[{
          label: t('invoices.voidAction'), icon: 'closeCircle', destructive: true,
          onPress: () => { void online('void', async () => { await voidInvoice(api, inv.id, ''); await refresh(); }); },
        }]}
      />
      <ActionSheet
        visible={reversing !== null}
        title={t('invoices.reverseTitle')}
        message={t('invoices.reverseBody')}
        onClose={() => setReversing(null)}
        actions={[{ label: t('invoices.reverse'), icon: 'repeat', destructive: true, onPress: () => { if (reversing) void reverse(reversing); } }]}
      />
    </>
  );
}
