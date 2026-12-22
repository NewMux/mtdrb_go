/**
 * Arranging an invoice that repeats, or changing one.
 *
 * Works without signal: the schedule is a record like any other, and the
 * server makes the invoices. The price typed here is what the client pays, so
 * for a practice registered for VAT it includes it, as on every invoice.
 */

import React, { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { chargedMinor, listOffers, type LocalOffer } from '@/features/catalog';
import { clientDetail } from '@/features/queries';
import {
  billedFrom, comingDates, deleteRecurring, pauseRecurring, recurringById, saveRecurring,
  type Cadence, type RecurringInvoice, type RecurringLine,
} from '@/features/recurring';
import { practiceProfile, type PracticeProfile } from '@/features/settings';
import { useT } from '@/i18n';
import { localDay } from '@/lib/day';
import { useApp, useQuery } from '@/state/app';
import { useAction } from '@/state/notice';
import {
  Avatar, Banner, Body, Button, EmptyState, FieldRow, HStack, ListRow, Section, Segmented, Spacer, Stepper, T, tap, ToggleRow, VStack,
} from '@/ui/components';
import { DateRow } from '@/ui/date-picker';
import { money, moneyInput, normaliseNumber, parseMoney } from '@/ui/format';
import { frequency } from '@/ui/recurring';
import { ActionSheet } from '@/ui/sheet';
import { space } from '@/ui/theme';

const MAX_SESSIONS = 500;
const MAX_VALIDITY = 3650;

/** A whole number in range; undefined for an empty field, null for anything else. */
function whole(text: string, min: number, max: number): number | null | undefined {
  const n = normaliseNumber(text).trim();
  if (n === '') return undefined;
  return /^\d{1,4}$/.test(n) && Number(n) >= min && Number(n) <= max ? Number(n) : null;
}

export default function RecurringEditScreen() {
  const { id, client } = useLocalSearchParams<{ id?: string; client?: string }>();
  const { t } = useT();
  const item = useQuery(async (db) => (id ? recurringById(db, id) : null), [id]);
  const owner = item.data?.clientId ?? client ?? '';
  const who = useQuery((db) => clientDetail(db, owner), [owner]);
  const practice = useQuery((db) => practiceProfile(db), []);
  const offers = useQuery((db) => listOffers(db), []).data;

  if (id && !item.loading && !item.data) {
    return <Body><EmptyState icon="repeat" hue="gray" title={t('recurring.gone')} message={t('recurring.goneBody')} /></Body>;
  }
  // The form's first answers come from all of them.
  if (item.loading || practice.loading || !offers || (!id && !who.data)) return <Body><View /></Body>;
  return (
    <RecurringForm key={id ?? 'new'} item={item.data ?? null} clientId={owner} clientName={who.data?.fullName ?? item.data?.clientName ?? ''}
      practice={practice.data} offers={offers} />
  );
}

function RecurringForm({ item, clientId, clientName, practice, offers }: {
  item: RecurringInvoice | null; clientId: string; clientName: string; practice: PracticeProfile | null; offers: LocalOffer[];
}) {
  const { db, account, touch, syncNow } = useApp();
  const i18n = useT();
  const { t, date } = i18n;
  const router = useRouter();
  const { busy, run } = useAction();
  const currency = item?.currency || account?.currency || 'EUR';
  const today = localDay();

  // Lines made elsewhere may be several; this form writes one, and leaves
  // the rest alone rather than losing them.
  const kept = item && item.lines.length > 1 ? item.lines : null;
  const line = item?.lines[0];
  const [description, setDescription] = useState(line?.description ?? '');
  const [sessions, setSessions] = useState(line?.package_credits ? String(line.quantity * line.package_credits) : '');
  const [price, setPrice] = useState(line ? moneyInput(line.quantity * line.unit_price_minor, currency) : '');
  const [validity, setValidity] = useState(line?.credits_expire_days ? String(line.credits_expire_days) : '');
  const [cadence, setCadence] = useState<Cadence>(item?.cadence ?? 'monthly');
  const [every, setEvery] = useState(item?.every ?? 1);
  const [startsOn, setStartsOn] = useState(item?.startsOn ?? today);
  const [endsOn, setEndsOn] = useState<string | null>(item?.endsOn ?? null);
  const defaultDays = practice?.invoiceDueDays ?? null;
  const [days, setDays] = useState(item ? String(item.dueDays ?? '') : String(defaultDays ?? ''));
  const [auto, setAuto] = useState(item?.autoIssue ?? false);
  const [notes, setNotes] = useState(item?.notes ?? '');
  const [ending, setEnding] = useState(false);

  const credits = whole(sessions, 1, MAX_SESSIONS);
  const priceMinor = parseMoney(price, currency);
  const expireDays = whole(validity, 1, MAX_VALIDITY);
  const dueDays = whole(days, 0, 365);
  const priceOk = kept !== null || (priceMinor !== null && priceMinor > 0);
  const valid = (kept !== null || (description.trim() !== '' && priceOk && credits !== null && (credits === undefined || expireDays !== null)))
    && dueDays !== null;

  const schedule = { startsOn, cadence, every, endsOn };
  const coming = comingDates(schedule, billedFrom(schedule, item, today));

  const choose = (o: LocalOffer) => {
    setDescription(o.name);
    setSessions(o.credits ? String(o.credits) : '');
    setPrice(moneyInput(chargedMinor(o, practice), currency));
    setValidity(o.credits && o.validityDays ? String(o.validityDays) : '');
    if (o.cycle === 'weekly') { setCadence('weekly'); setEvery(1); }
    if (o.cycle === 'monthly') { setCadence('monthly'); setEvery(1); }
    if (o.cycle === 'annual') { setCadence('monthly'); setEvery(12); }
  };

  const lines = (): RecurringLine[] => kept ?? [{
    kind: credits ? 'package' : 'service', description: description.trim(), quantity: 1, unit_price_minor: priceMinor!,
    ...(credits ? { package_credits: credits } : {}), ...(credits && expireDays ? { credits_expire_days: expireDays } : {}),
  }];

  const done = async (work: () => Promise<unknown>) => run(async () => {
    if (!db) return;
    await work();
    tap('success');
    touch();
    void syncNow();
    router.back();
  });
  const save = () => done(() => saveRecurring(db!, {
    clientId, currency, lines: lines(), notes, ...schedule, autoIssue: auto, dueDays: dueDays ?? null, paymentMethodId: item?.paymentMethodId ?? null,
  }, item?.id));

  return (
    <>
      <Body keyboard>
        <View style={{ paddingHorizontal: space.lg, gap: space.md }}>
          <HStack gap={space.md}>
            <Avatar name={clientName} size={44} />
            <VStack gap={0} style={{ flex: 1 }}>
              <T variant="headline">{clientName}</T>
              <T variant="footnote" tone="label2">
                {item ? [frequency(i18n, item), item.nextRunOn === null ? t('recurring.ended') : null].filter(Boolean).join(' · ') : t('recurring.add')}
              </T>
            </VStack>
          </HStack>
          {item?.problem ? <Banner tone="orange" message={t(`recurring.problem.${item.problem}`)} /> : null}
          {item?.paused ? (
            <Banner tone="gray" icon="pause" title={t('recurring.paused')} message={t('recurring.resumeNote')}
              action={t('recurring.resume')} onAction={() => { void done(() => pauseRecurring(db!, item, false)); }} />
          ) : null}
        </View>

        {kept ? (
          <Section title={t('recurring.what')} footer={t('recurring.manyLines')}>
            {kept.map((l, i) => (
              <ListRow key={i} first={i === 0} title={l.description} value={money(l.quantity * l.unit_price_minor, currency)} valueTone="label" />
            ))}
          </Section>
        ) : (
          <>
            {!item && offers.length > 0 ? (
              <Section title={t('sell.fromList')}>
                {offers.map((o, i) => (
                  <ListRow key={o.id} first={i === 0} title={o.name} value={money(chargedMinor(o, practice), o.currency || currency)} valueTone="label"
                    subtitle={o.credits ? t('packages.sessions', { count: o.credits }) : t(`packages.cycle.${o.cycle}`)}
                    accessory={o.name === description ? 'check' : 'none'} onPress={() => choose(o)} />
                ))}
              </Section>
            ) : null}
            <Section title={t('recurring.what')} footer={practice?.vatRegistered ? t('recurring.vatNote') : undefined}>
              <FieldRow first label={t('recurring.description')} value={description} onChangeText={setDescription} placeholder={t('recurring.descriptionHint')} />
              <FieldRow label={t('recurring.price')} value={price} onChangeText={setPrice} keyboardType="decimal-pad" suffix={currency} placeholder="0" />
            </Section>
            <Section footer={t('recurring.sessionsFooter')}>
              <FieldRow first label={t('recurring.sessions')} value={sessions} onChangeText={setSessions} keyboardType="number-pad" placeholder={t('recurring.sessionsHint')} />
              {credits ? (
                <FieldRow label={t('recurring.validity')} value={validity} onChangeText={setValidity} keyboardType="number-pad" placeholder={t('sell.never')} />
              ) : null}
            </Section>
          </>
        )}

        <Section title={t('recurring.when')} plain>
          <Segmented options={(['weekly', 'monthly'] as const).map((value) => ({ value, label: t(`recurring.unit.${value}`) }))}
            value={cadence} onChange={setCadence} />
          <Spacer size={space.md} />
          <Stepper label={t('recurring.every')} value={every} min={1} onChange={(v) => setEvery(Math.min(v, 12))}
            format={(v) => frequency(i18n, { cadence, every: v })} />
        </Section>
        <Section footer={[
          coming.length > 0 ? t('recurring.coming', { dates: coming.map((d) => date(d, 'short')).join(t('common.listSeparator')) }) : t('recurring.comingNone'),
          cadence === 'monthly' && Number(startsOn.slice(8)) > 28 ? t('recurring.monthEnd') : null,
        ].filter(Boolean).join(' ')}>
          <DateRow first label={t('recurring.starts')} value={startsOn} min={item ? undefined : today}
            onChange={(d) => { if (!d) return; setStartsOn(d); if (endsOn && endsOn < d) setEndsOn(null); }} />
          <DateRow label={t('recurring.ends')} value={endsOn} min={startsOn} none={t('recurring.never')} onChange={setEndsOn} />
        </Section>

        <Section footer={t('recurring.shareNote')}>
          <FieldRow first label={t('recurring.days')} value={days} onChangeText={setDays} keyboardType="number-pad"
            // Left empty it follows the practice, so that is what it says.
            placeholder={defaultDays ? i18n.number(defaultDays) : t(defaultDays === 0 ? 'recurring.daysHint' : 'recurring.daysNone')} />
          <FieldRow label={t('recurring.note')} value={notes} onChangeText={setNotes} placeholder={t('recurring.noteHint')} />
          <ToggleRow title={t('recurring.auto')} subtitle={t('recurring.autoBody')} value={auto} onChange={setAuto} />
        </Section>

        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
          {price.trim() !== '' && !priceOk ? <Banner tone="red" message={t('recurring.invalidPrice')} /> : null}
          {credits === null ? <Banner tone="red" message={t('recurring.invalidSessions')} /> : null}
          {credits && expireDays === null ? <Banner tone="red" message={t('recurring.invalidValidity')} /> : null}
          {dueDays === null ? <Banner tone="red" message={t('recurring.invalidDays')} /> : null}
          <Button label={t('recurring.save')} variant="filled" full busy={busy} disabled={!valid} onPress={() => { void save(); }} />
          {item && !item.paused && item.nextRunOn !== null ? (
            <Button label={t('recurring.pause')} icon="pause" variant="gray" full disabled={busy} onPress={() => { void done(() => pauseRecurring(db!, item, true)); }} />
          ) : null}
          {item ? <Button label={t('recurring.end')} variant="destructive" full disabled={busy} onPress={() => setEnding(true)} /> : null}
        </View>
        <Spacer />
      </Body>
      <ActionSheet
        visible={ending}
        title={t('recurring.endTitle')}
        message={t('recurring.endBody')}
        onClose={() => setEnding(false)}
        actions={[{ label: t('recurring.end'), icon: 'closeCircle', destructive: true, onPress: () => { void done(() => deleteRecurring(db!, item!.id)); } }]}
      />
    </>
  );
}
