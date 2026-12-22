/**
 * The practice itself: its name on an invoice, its country and clock, the
 * currency its books are kept in, and its VAT.
 */

import React, { useState } from 'react';
import { useRouter } from 'expo-router';

import type { SettingsPatch } from '@/api/account';
import { COUNTRIES, defaultVatRate, leviesVat, validTrn } from '@/features/onboarding';
import type { PracticeProfile } from '@/features/settings';
import { zoneCity, zoneOffset } from '@/features/timezones';
import { useT } from '@/i18n';
import { FieldRow, ListRow, Section, T, ToggleRow } from '@/ui/components';
import { latinDigits, normaliseNumber } from '@/ui/format';
import { LogoSection } from '@/ui/logo';
import { countryName, PracticePage, SaveBar, useSaveSettings } from '@/ui/settings';
import { space } from '@/ui/theme';

export default function PracticeScreen() {
  return <PracticePage>{(start, live, canEdit) => <PracticeForm start={start} live={live} canEdit={canEdit} />}</PracticePage>;
}

function PracticeForm({ start, live, canEdit }: { start: PracticeProfile; live: PracticeProfile; canEdit: boolean }) {
  const i18n = useT();
  const { t } = i18n;
  const router = useRouter();
  const form = useSaveSettings();

  const [name, setName] = useState(start.businessName);
  const [country, setCountry] = useState(start.country);
  const [choosing, setChoosing] = useState(false);
  const [currency, setCurrency] = useState(start.currency);
  const [registered, setRegistered] = useState(start.vatRegistered);
  const [trn, setTrn] = useState(start.trn);
  const [rate, setRate] = useState(String(start.vatRateBp / 100));
  const [inclusive, setInclusive] = useState(start.pricesIncludeVat);

  const rateBp = Math.round(Number(normaliseNumber(rate)) * 100);
  const trnOk = validTrn(country, trn);
  const ok = name.trim() !== '' && /^[A-Z]{3}$/.test(currency)
    && (!registered || (trnOk && rate.trim() !== '' && Number.isFinite(rateBp) && rateBp >= 0 && rateBp <= 10000));

  // Only what changed: two devices editing different things must not undo
  // each other, and a currency sent unchanged could be refused as locked.
  const patch: SettingsPatch = {};
  if (name.trim() !== start.businessName) patch.business_name = name.trim();
  if (country && country !== start.country) patch.country = country;
  if (currency !== start.currency) patch.currency = currency;
  if (registered !== start.vatRegistered) patch.vat_registered = registered;
  if (registered && trn.trim() !== start.trn) patch.trn = trn.trim();
  if ((registered || patch.country) && rateBp !== start.vatRateBp && Number.isFinite(rateBp)) patch.vat_rate_bp = rateBp;
  if (inclusive !== start.pricesIncludeVat) patch.prices_include_vat = inclusive;
  const changed = Object.keys(patch).length > 0;

  return (
    <>
      <Section footer={t('business.businessNameHint')}>
        <FieldRow first label={t('business.businessName')} value={name} onChangeText={setName} autoCapitalize="words" />
      </Section>

      <LogoSection mediaId={live.logoMediaId} canEdit={canEdit} />

      <Section footer={t('business.countryHint')}>
        <ListRow first title={t('business.country')} value={country ? countryName(country, i18n) : t('business.chooseCountry')} onPress={() => setChoosing(!choosing)} />
        {choosing ? COUNTRIES.map((code) => (
          <ListRow
            key={code}
            title={countryName(code, i18n)}
            accessory={country === code ? 'check' : 'none'}
            onPress={() => {
              setCountry(code);
              setChoosing(false);
              // Where VAT is not in play, the new country's rate is the one a
              // later registration should start from.
              if (!registered) setRate(String(defaultVatRate(code) / 100));
            }}
          />
        )) : null}
      </Section>

      <Section footer={t('business.timezoneHint')}>
        <ListRow first title={t('business.timezone')} value={`${zoneCity(live.timezone)} ${zoneOffset(live.timezone)}`.trim()} onPress={() => router.push('/settings/timezone')} />
      </Section>

      <Section footer={live.currencyLocked ? t('business.currencyLocked') : t('onboarding.practice.currencyHint')}>
        {live.currencyLocked
          ? <ListRow first title={t('business.currency')} value={live.currency} accessory="none" />
          : <FieldRow first label={t('business.currency')} value={currency} onChangeText={(v) => setCurrency(v.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3))} autoCapitalize="none" />}
      </Section>

      <Section title={t('business.vat')} footer={country && !leviesVat(country) ? t('onboarding.tax.noVat', { country: countryName(country, i18n) }) : undefined}>
        <ToggleRow first title={t('onboarding.tax.registered')} subtitle={t('onboarding.tax.registeredHint')} value={registered} onChange={setRegistered} />
        {registered ? (
          <>
            <FieldRow label={t('onboarding.tax.trn')} value={trn} onChangeText={(v) => setTrn(latinDigits(v))} keyboardType="number-pad" autoCapitalize="none" />
            <FieldRow label={t('onboarding.tax.rate')} value={rate} onChangeText={setRate} keyboardType="decimal-pad" suffix="%" />
          </>
        ) : null}
        <ToggleRow title={t('packages.includesVat')} subtitle={t('packages.includesVatHint')} value={inclusive} onChange={setInclusive} />
      </Section>
      {registered && trn.trim() !== '' && !trnOk
        ? <T variant="footnote" tone="red" style={{ marginHorizontal: space.xxl, marginTop: space.sm }}>{t('onboarding.tax.trnHint')}</T>
        : null}

      <SaveBar form={form} hidden={!canEdit} disabled={!ok || !changed} onSave={() => { void form.save(patch); }} />
    </>
  );
}
