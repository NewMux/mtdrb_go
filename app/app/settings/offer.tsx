/** One package on the price list: sessions, a price, and how long they last. */

import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import { archiveOffer, listOffers, saveOffer, type LocalOffer } from '@/features/catalog';
import { allSessionTypes } from '@/features/settings';
import { useT } from '@/i18n';
import { DEMO, useApp, useQuery } from '@/state/app';
import { Banner, Body, Button, ChipBar, FieldRow, Section, Segmented, T, tap } from '@/ui/components';
import { money, moneyInput, normaliseNumber, parseMoney } from '@/ui/format';
import { ActionSheet } from '@/ui/sheet';
import { space } from '@/ui/theme';

/** The server's limits. */
const MAX_SESSIONS = 1000;
const MAX_DAYS = 3650;
const ANY = '__any';

export default function OfferScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const offers = useQuery((db) => listOffers(db, true), []).data;
  if (!offers) return <Body><View /></Body>;
  return <OfferForm offer={offers.find((o) => o.id === id)} />;
}

const whole = (text: string, max: number): number | null => {
  const n = normaliseNumber(text);
  return /^\d{1,4}$/.test(n) && Number(n) >= 1 && Number(n) <= max ? Number(n) : null;
};

function OfferForm({ offer }: { offer?: LocalOffer }) {
  const { api, db, account, touch, syncNow } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const router = useRouter();
  const currency = offer?.currency || account?.currency || 'EUR';
  const types = (useQuery((d) => allSessionTypes(d), []).data ?? []).filter((x) => !x.archived || x.id === offer?.sessionTypeId);

  const [name, setName] = useState(offer?.name ?? '');
  const [kind, setKind] = useState<'session_pack' | 'semi_private'>(offer?.kind === 'semi_private' ? 'semi_private' : 'session_pack');
  const [sessions, setSessions] = useState(offer?.credits ? String(offer.credits) : '10');
  const [price, setPrice] = useState(offer ? moneyInput(offer.priceMinor, currency) : '');
  const [days, setDays] = useState(offer?.validityDays ? String(offer.validityDays) : '');
  const [type, setType] = useState<string>(offer?.sessionTypeId ?? ANY);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const credits = whole(sessions, MAX_SESSIONS);
  const priceMinor = parseMoney(price, currency);
  const validityDays = days.trim() === '' ? null : whole(days, MAX_DAYS);
  const daysOk = days.trim() === '' || validityDays !== null;
  const ok = name.trim() !== '' && credits !== null && priceMinor !== null && priceMinor > 0 && daysOk;

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      tap('success');
      touch();
      void syncNow();
      router.back();
    } catch (cause) {
      setError(cause instanceof NetworkError ? t('priceList.offline') : describeError(cause, i18n));
      setBusy(false);
    }
  };

  const save = () => attempt(() => saveOffer(db!, DEMO ? null : api, {
    id: offer?.id, name, kind, credits: credits!, priceMinor: priceMinor!, validityDays, sessionTypeId: type === ANY ? null : type,
  }));

  return (
    <>
      <Stack.Screen options={{ title: offer ? t('priceList.edit') : t('priceList.new') }} />
      <Body keyboard>
        <View style={{ paddingHorizontal: space.lg }}>
          <Segmented
            options={[{ value: 'session_pack', label: t('packages.kind.session_pack') }, { value: 'semi_private', label: t('packages.kind.semi_private') }]}
            value={kind} onChange={setKind}
          />
        </View>
        <Section footer={credits !== null && priceMinor ? t('priceList.perSession', { amount: money(Math.round(priceMinor / credits), currency) }) : undefined}>
          <FieldRow first label={t('packages.name')} value={name} onChangeText={setName} placeholder={t('priceList.namePlaceholder')} />
          <FieldRow label={t('packages.credits')} value={sessions} onChangeText={setSessions} keyboardType="number-pad" />
          <FieldRow label={t('priceList.price')} value={price} onChangeText={setPrice} keyboardType="decimal-pad" suffix={currency} placeholder="0" />
        </Section>
        <Section footer={t('packages.validityHint')}>
          <FieldRow first label={t('packages.validity')} value={days} onChangeText={setDays} keyboardType="number-pad" placeholder={t('sell.never')} />
        </Section>
        {types.length > 0 ? (
          <View style={{ marginTop: space.xl }}>
            <T variant="footnote" tone="label2" weight="600" style={{ marginHorizontal: space.xl, marginBottom: space.sm }}>{t('priceList.forType').toUpperCase()}</T>
            <ChipBar options={[{ value: ANY, label: t('priceList.anyType') }, ...types.map((x) => ({ value: x.id, label: x.name }))]} value={type} onChange={setType} />
          </View>
        ) : null}
        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
          {sessions.trim() !== '' && credits === null ? <Banner tone="red" message={t('priceList.creditsInvalid')} /> : null}
          {daysOk ? null : <Banner tone="red" message={t('priceList.validityInvalid')} />}
          {error ? <Banner tone="red" message={error} /> : null}
          <Button label={t('priceList.save')} variant="filled" full busy={busy} disabled={!ok} onPress={() => { void save(); }} />
          {offer && !offer.archived ? <Button label={t('priceList.remove')} variant="destructive" full onPress={() => setRemoving(true)} /> : null}
        </View>
      </Body>
      <ActionSheet
        visible={removing}
        title={t('priceList.removeTitle', { name: offer?.name ?? '' })}
        message={t('priceList.removeBody')}
        onClose={() => setRemoving(false)}
        actions={[{ label: t('priceList.remove'), icon: 'archive', destructive: true, onPress: () => { void attempt(() => archiveOffer(db!, DEMO ? null : api, offer!.id, true)); } }]}
      />
    </>
  );
}
