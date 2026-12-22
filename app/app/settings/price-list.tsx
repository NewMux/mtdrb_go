/** What the practice sells, and for how much. */

import React, { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';

import { NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import { archiveOffer, listOffers, type LocalOffer } from '@/features/catalog';
import { useT } from '@/i18n';
import { DEMO, useApp, useQuery } from '@/state/app';
import { Banner, Body, Button, EmptyState, ListRow, Section } from '@/ui/components';
import { money } from '@/ui/format';
import { space } from '@/ui/theme';

export default function PriceListScreen() {
  const { api, db, account, touch } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const router = useRouter();
  const offers = useQuery((d) => listOffers(d, true), []);
  useFocusEffect(useCallback(() => { offers.reload(); }, [offers.reload]));
  const [error, setError] = useState<string | null>(null);

  const all = offers.data ?? [];
  const selling = all.filter((o) => !o.archived);
  const past = all.filter((o) => o.archived);
  const add = () => router.push('/settings/offer');

  const line = (o: LocalOffer) => [
    o.credits ? t('packages.sessions', { count: o.credits }) : t('priceList.byTime'),
    o.credits ? (o.validityDays ? t('packages.validFor', { count: o.validityDays }) : t('packages.noExpiry')) : null,
    o.sessionTypeName,
    o.priceIncludesVat ? null : t('packages.exclVat'),
  ].filter(Boolean).join(' · ');

  const restore = async (o: LocalOffer) => {
    if (!db) return;
    setError(null);
    try {
      await archiveOffer(db, DEMO ? null : api, o.id, false);
      touch();
    } catch (cause) {
      setError(cause instanceof NetworkError ? t('priceList.offline') : describeError(cause, i18n));
    }
  };

  if (offers.data && all.length === 0) {
    return (
      <Body>
        <EmptyState icon="tag" hue="green" title={t('packages.emptyTitle')} message={t('packages.emptyBody')}
          action={t('priceList.add')} onAction={add} />
      </Body>
    );
  }
  return (
    <Body>
      {error ? <Banner tone="orange" message={error} style={{ marginHorizontal: space.lg }} /> : null}
      <Section footer={t('priceList.intro')}>
        {selling.map((o, i) => (
          // An offer sold by time has terms this app cannot sell or edit yet:
          // it is listed, so the list is whole, and left alone.
          <ListRow key={o.id} first={i === 0} title={o.name} subtitle={line(o)} value={money(o.priceMinor, o.currency || account?.currency || 'EUR')} valueTone="label"
            onPress={o.credits ? () => router.push({ pathname: '/settings/offer', params: { id: o.id } }) : undefined} />
        ))}
        <ListRow first={selling.length === 0} icon="plus" hue="tint" title={t('priceList.add')} titleTone="tint" accessory="none" onPress={add} />
      </Section>
      {past.length > 0 ? (
        <Section title={t('priceList.sold')}>
          {past.map((o, i) => (
            <ListRow key={o.id} first={i === 0} title={o.name} titleTone="label2" subtitle={line(o)} accessory="none"
              trailing={<Button label={t('priceList.restore')} size="small" variant="gray" onPress={() => { void restore(o); }} />}
              accessibilityLabel={t('priceList.restoreNamed', { name: o.name })} />
          ))}
        </Section>
      ) : null}
    </Body>
  );
}
