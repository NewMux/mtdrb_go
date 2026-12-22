/**
 * Selling a package — Journey B, start to share.
 *
 * Issue the invoice, then hand the client a link over whatever they already
 * use. CoachPulse takes no card: the link carries the trainer's own bank
 * details, the client pays into them, and the trainer marks it paid — or
 * turns on "Paid now" for money already in hand.
 *
 * With a price list it takes two taps: the pack, then Issue. A pack from the
 * list is sold as one price; its terms are copied onto the invoice, so a later
 * change to the list changes nothing already sold.
 *
 * This is the one screen that needs a connection, and it says so before the
 * trainer starts typing rather than after they tap Issue.
 */

import React, { useRef, useState } from 'react';
import { Share, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import type { Invoice, PaymentInstrument, ShareLink } from '@/api/types';
import { recordPayment } from '@/features/actions';
import { saleKeeper, sellPackage } from '@/features/billing';
import { chargedMinor, expiryFor, listOffers, sellable, type LocalOffer } from '@/features/catalog';
import { markInvoiceShared } from '@/features/onboarding';
import { paymentMethods, practiceProfile } from '@/features/settings';
import { useT } from '@/i18n';
import { addLocalDays, localDay } from '@/lib/day';
import { DEMO, useApp, useQuery } from '@/state/app';
import { useAttempt } from '@/state/notice';
import { instrumentLabel, instrumentOptions } from '@/ui/business';
import {
  Avatar, Banner, Body, Button, Card, FieldRow, HStack, IconBubble, ListRow, Section, Segmented, T, tap, ToggleRow, VStack,
} from '@/ui/components';
import { DateRow } from '@/ui/date-picker';
import { currencyExponent, money, moneyInput, parseMoney, parseReps, ratePercent } from '@/ui/format';
import { useIsOwner } from '@/ui/settings';
import { space } from '@/ui/theme';

const PRESETS = [5, 10, 20];

interface Issued {
  invoice: Invoice;
  share: ShareLink | null;
  /** What "Paid now" came to: queued, failed to queue, or not asked for. */
  payment: { minor: number; instrument: PaymentInstrument } | 'failed' | null;
}

export default function SellPackageScreen() {
  const offers = useQuery((d) => listOffers(d), []).data;
  const practice = useQuery((d) => practiceProfile(d), []);
  // The form's defaults come from both, so it waits the instant they take.
  if (!offers || (!practice.data && practice.loading)) return <Body><View /></Body>;
  // Priced as the client will be charged, tax included.
  const priced = sellable(offers).map((o) => ({ ...o, priceMinor: chargedMinor(o, practice.data) }));
  return <SellForm offers={priced} dueDays={practice.data?.invoiceDueDays ?? null} />;
}

function SellForm({ offers, dueDays }: { offers: LocalOffer[]; dueDays: number | null }) {
  const { client, name } = useLocalSearchParams<{ client: string; name?: string }>();
  const { api, db, account, sync, syncNow, touch } = useApp();
  const router = useRouter();
  const i18n = useT();
  const attempt = useAttempt();
  const { t, number } = i18n;
  const owner = useIsOwner();
  const practice = useQuery((d) => practiceProfile(d), []).data;
  const methods = useQuery((d) => paymentMethods(d), []).data;
  const currency = account?.currency ?? 'EUR';

  // By id, not by copy: the price can be changed from the price list while
  // this form waits underneath, and the old one must not be what is sold.
  const [offerId, setOfferId] = useState<string | null>(null);
  const offer = offers.find((o) => o.id === offerId) ?? null;
  const [custom, setCustom] = useState(offers.length === 0);
  const [description, setDescription] = useState(() => t('sell.packName', { count: 10 }));
  const [credits, setCredits] = useState('10');
  const [price, setPrice] = useState(() => moneyInput(50 * 10 ** currencyExponent(currency), currency));
  const [dueDate, setDueDate] = useState<string | null>(dueDays === null ? null : localDay(addLocalDays(new Date(), dueDays)));
  const [expiresOn, setExpiresOn] = useState<string | null>(null);
  const [paidNow, setPaidNow] = useState(false);
  const [instrument, setInstrument] = useState<PaymentInstrument>('cash');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);
  const keyFor = useRef(saleKeeper()).current;

  const creditCount = offer ? offer.credits : parseReps(credits);
  const priceMinor = offer ? offer.priceMinor : parseMoney(price, currency);
  const typed = creditCount === null || priceMinor === null ? null : offer ? priceMinor : creditCount * priceMinor;
  // The prices on an invoice include VAT. A practice that quotes "plus VAT"
  // types its own price here, and the tax goes on the whole pack: on each
  // session it would be rounded once for every one of them.
  const plusVat = offer === null && practice?.vatRegistered === true && !practice.pricesIncludeVat;
  const total = typed === null || !plusVat ? typed : chargedMinor({ priceMinor: typed, priceIncludesVat: false }, practice);
  const chosen = offer !== null || custom;
  const ready = chosen && total !== null && creditCount !== null && creditCount >= 1 && (offer !== null || description.trim() !== '');

  const choose = (o: LocalOffer) => {
    setOfferId(o.id);
    setCustom(false);
    setExpiresOn(expiryFor(o));
  };

  const issue = async () => {
    if (!ready || creditCount === null || priceMinor === null || total === null) return;
    if (DEMO) { setError(t('demo.readOnly')); return; }
    setBusy(true);
    setError(null);
    try {
      const sale = {
        clientId: client, credits: creditCount, currency, dueDate, expiresOn,
        ...(offer
          ? { description: offer.name, unitPriceMinor: 0, packPriceMinor: offer.priceMinor }
          : plusVat ? { description: description.trim(), unitPriceMinor: 0, packPriceMinor: total }
          : { description: description.trim(), unitPriceMinor: priceMinor }),
      };
      const result = await sellPackage(api, sale, keyFor(sale));
      // Queued like any payment, after the invoice exists: the server decides
      // whether it settles. A failure here must not hide that the invoice was
      // issued.
      let payment: Issued['payment'] = null;
      const due = result.invoice.total_minor;
      if (paidNow && db && due > 0) {
        try {
          await recordPayment(db, result.invoice.id, due, instrument, { currency: result.invoice.currency || currency });
          payment = { minor: due, instrument };
        } catch {
          payment = 'failed';
        }
      }
      tap('success');
      setIssued({ ...result, payment });
      // The new package and invoice are the server's rows; pulling them is how
      // they reach this device's mirror.
      await syncNow();
      touch();
    } catch (cause) {
      setError(cause instanceof NetworkError ? t('sellPackage.offlineError') : describeError(cause, i18n));
    } finally {
      setBusy(false);
    }
  };

  const shareLink = () => attempt(async () => {
    if (!issued?.share) return;
    const result = await Share.share({
      message: t('sellPackage.shareMessage', { number: issued.invoice.number ?? '', url: issued.share.url }),
      url: issued.share.url,
    });
    // Ticks "Share an invoice" off the set-up checklist. Android cannot say
    // whether the sheet was used, only that it opened, and that is enough.
    if (db && result.action !== Share.dismissedAction) {
      await markInvoiceShared(db);
      touch();
    }
  });

  if (issued) {
    const amount = (minor: number) => money(minor, issued.invoice.currency || currency);
    return (
      <Body>
        <VStack align="center" gap={space.sm} style={{ paddingHorizontal: space.xl, paddingTop: space.lg }}>
          <IconBubble icon="checkCircle" hue="green" size={72} />
          <T variant="title2" align="center">{t('sell.issued')}</T>
          <T variant="subhead" tone="label2" align="center">
            {issued.invoice.number ? `${issued.invoice.number} · ` : ''}{t('sell.issuedBody', { name: name ?? t('sell.client') })}
          </T>
        </VStack>

        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
          <Card>
            <T variant="footnote" tone="label2" weight="600">{issued.payment && issued.payment !== 'failed' ? t('sell.total') : t('sell.toCollect')}</T>
            <T variant="metric">{amount(issued.invoice.total_minor)}</T>
          </Card>
          {issued.payment === 'failed' ? <Banner tone="red" message={t('sell.paymentNotQueued')} />
            : issued.payment ? (
              <Banner tone="green" message={t('sell.paymentQueued', {
                amount: amount(issued.payment.minor), how: instrumentLabel(i18n, issued.payment.instrument),
              })} />
            ) : null}
        </View>

        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.sm }}>
          {issued.share ? (
            <>
              <Button label={issued.payment ? t('sell.sendReceipt') : t('sellPackage.sendLink')} icon="share" variant="filled" full onPress={() => { void shareLink(); }} />
              <T variant="footnote" tone="label2" align="center">{t('sellPackage.linkWarning')}</T>
            </>
          ) : <Banner tone="gray" message={t('sellPackage.noLink')} />}
          <Button label={t('sell.openInvoice')} variant="tinted" full
            onPress={() => router.replace({ pathname: '/invoice/[id]', params: { id: issued.invoice.id } })} />
          <Button label={t('sell.done')} variant="gray" full onPress={() => router.back()} />
        </View>
      </Body>
    );
  }

  return (
    <Body keyboard>
      <View style={{ paddingHorizontal: space.lg, gap: space.md }}>
        <HStack gap={space.md}>
          <Avatar name={name ?? t('sell.client')} size={44} />
          <VStack gap={0}>
            <T variant="headline">{name ?? t('sell.client')}</T>
            <T variant="footnote" tone="label2">{t('sell.newPackage')}</T>
          </VStack>
        </HStack>
        {sync.offline ? <Banner tone="orange" icon="offline" message={t('sellPackage.offline')} /> : null}
        {owner && methods?.length === 0 ? (
          <Banner tone="orange" title={t('paymentMethods.missing')} message={t('paymentMethods.missingBody')}
            action={t('paymentMethods.add')} onAction={() => router.push('/settings/payment-method')} />
        ) : null}
      </View>

      {offers.length > 0 ? (
        <Section title={t('sell.fromList')} action={t('sell.manage')} onAction={() => router.push('/settings/price-list')}>
          {offers.map((o, i) => (
            <ListRow key={o.id} first={i === 0} title={o.name} value={money(o.priceMinor, o.currency || currency)} valueTone="label"
              subtitle={[
                t('packages.sessions', { count: o.credits ?? 0 }),
                o.validityDays ? t('packages.validFor', { count: o.validityDays }) : null, o.sessionTypeName,
                o.priceIncludesVat ? null : practice?.vatRegistered ? t('packages.inclVat') : null,
              ].filter(Boolean).join(' · ')}
              accessory={offer?.id === o.id ? 'check' : 'none'} onPress={() => choose(o)} />
          ))}
          <ListRow title={t('sell.custom')} accessory={custom ? 'check' : 'none'}
            onPress={() => { setOfferId(null); setCustom(true); setExpiresOn(null); }} />
        </Section>
      ) : null}

      {custom ? (
        <>
          <Section title={t('sell.sessions')} plain>
            <Segmented
              options={PRESETS.map((p) => ({ value: String(p), label: t('sell.presets', { count: p }) }))}
              value={PRESETS.includes(Number(credits)) ? credits : '__custom'}
              onChange={(v) => { setCredits(v); setDescription(t('sell.packName', { count: Number(v) })); }}
            />
          </Section>
          <Section>
            <FieldRow first label={t('sellPackage.description')} value={description} onChangeText={setDescription} />
            <FieldRow label={t('sell.sessions')} value={credits} onChangeText={setCredits} keyboardType="number-pad" />
            <FieldRow label={t('sell.priceEach')} value={price} onChangeText={setPrice} keyboardType="decimal-pad" suffix={currency} />
          </Section>
          {offers.length === 0 ? (
            <Banner tone="gray" icon="tag" message={t('sell.makeList')} action={t('sell.makeListAction')}
              onAction={() => router.push('/settings/price-list')} style={{ marginHorizontal: space.lg, marginTop: space.lg }} />
          ) : null}
        </>
      ) : null}

      <Section title={t('sell.dates')}>
        {/* A practice that sets a number of days always gets a date: the server
            would fill one in, so "No date" is only offered where it is true. */}
        <DateRow first label={t('sell.due')} value={dueDate} min={localDay()} none={dueDays === null ? t('sell.onReceipt') : undefined} onChange={setDueDate} />
        <DateRow label={t('sell.expires')} value={expiresOn} min={localDay(addLocalDays(new Date(), 1))} none={t('sell.never')} onChange={setExpiresOn} />
      </Section>

      <Section>
        <ToggleRow first icon="money" hue="green" title={t('sell.paidNow')} subtitle={t('sell.paidNowBody')} value={paidNow} onChange={setPaidNow} />
      </Section>
      {paidNow ? (
        <View style={{ paddingHorizontal: space.lg, marginTop: space.md }}>
          <Segmented options={instrumentOptions(i18n)} value={instrument} onChange={setInstrument} />
        </View>
      ) : null}

      <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.lg }}>
        <Card>
          <HStack justify="space-between" align="flex-end">
            <VStack gap={2} style={{ flex: 1 }}>
              <T variant="headline">{t('sell.total')}</T>
              <T variant="footnote" tone="label2">
                {chosen && creditCount ? `${t('sell.presets', { count: creditCount })}. ` : ''}{t('sell.held')}
              </T>
            </VStack>
            <T variant="metricSmall">{!chosen || total === null ? '—' : money(total, currency)}</T>
          </HStack>
        </Card>
        {plusVat && custom ? <T variant="footnote" tone="label2">{t('sell.plusVat', { rate: ratePercent(practice.vatRateBp, number) })}</T> : null}
        {error ? <Banner tone="red" message={error} /> : null}
        <Button
          label={paidNow ? t('sell.issueAndRecord') : t('sell.issue')}
          icon="invoice"
          variant="filled"
          full
          onPress={() => { void issue(); }}
          disabled={!ready}
          busy={busy}
        />
      </View>
    </Body>
  );
}
