/**
 * Taking a client's measurements: the scale, the five places everyone
 * measures, and any others this trainer cares about.
 *
 * The same form corrects one. A reading is a fact about a day, so a mistake
 * is replaced rather than edited in place (features/measurements.ts).
 */

import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { recordBiometrics } from '@/features/actions';
import { siteLabel, valueText } from '@/features/goals';
import { bodyReadings, correctReading, MAX_SITE_NAME, parseBodyWeight, parseSite, siteKey, sitesOf, type BodyReading } from '@/features/measurements';
import { useT } from '@/i18n';
import { localDay, parseDay } from '@/lib/day';
import { useApp } from '@/state/app';
import { useAction, useAttempt } from '@/state/notice';
import { Body, Button, FieldRow, Section, Spacer, T, tap } from '@/ui/components';
import { DateRow } from '@/ui/date-picker';
import { parseBodyFat, unitLabel } from '@/ui/format';
import { space } from '@/ui/theme';

interface Form { day: string; weight: string; fat: string; sites: Record<string, string>; notes: string }

export default function MeasureScreen() {
  const { client, entry } = useLocalSearchParams<{ client: string; entry?: string }>();
  const { db, touch, syncNow, prefs } = useApp();
  const { t } = useT();
  const router = useRouter();
  const units = prefs.units;

  const [places, setPlaces] = useState<string[] | null>(null);
  const [before, setBefore] = useState<{ reading: BodyReading; form: Form } | null>(null);
  const [form, setForm] = useState<Form>({ day: localDay(), weight: '', fat: '', sites: {}, notes: '' });
  const [place, setPlace] = useState('');
  const attempt = useAttempt();
  const { busy, run } = useAction();

  useEffect(() => {
    if (!db) return;
    void attempt(async () => {
      const readings = await bodyReadings(db, client);
      setPlaces(sitesOf(readings));
      const reading = readings.find((r) => r.id === entry);
      if (!reading) return;
      const filled: Form = {
        day: reading.measuredOn,
        weight: valueText('body_weight', reading.weightGrams, units),
        fat: valueText('body_fat', reading.bodyFatBP, units),
        sites: Object.fromEntries(Object.entries(reading.circumferences).map(([s, mm]) => [s, valueText('circumference', mm, units)])),
        notes: reading.notes,
      };
      setBefore({ reading, form: filled });
      setForm(filled);
    });
  }, [db, client, entry, units, attempt]);

  if (!places) return <Body><Spacer /></Body>;

  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  // Left as it was, a figure is what was stored, not what survives being
  // written in pounds and read back.
  const read = (text: string, was: string | undefined, stored: number | null | undefined, parse: (s: string) => number | null) => (
    text.trim() === '' ? undefined : before && text === was ? stored ?? undefined : parse(text)
  );
  const weight = read(form.weight, before?.form.weight, before?.reading.weightGrams, (s) => parseBodyWeight(s, units));
  const fat = read(form.fat, before?.form.fat, before?.reading.bodyFatBP, parseBodyFat);
  const lengths = places.map((s) => [s, read(form.sites[s] ?? '', before?.form.sites[s], before?.reading.circumferences[s], parseSite)] as const);
  const invalid = weight === null || fat === null || lengths.some(([, mm]) => mm === null);
  const circumferences = Object.fromEntries(lengths.filter((e): e is readonly [string, number] => typeof e[1] === 'number'));
  const empty = weight === undefined && fat === undefined && Object.keys(circumferences).length === 0;

  const key = siteKey(place, t);
  const taken = key !== null && places.includes(key);
  const addPlace = () => {
    if (!key || taken) return;
    setPlaces([...places, key]);
    setPlace('');
  };

  const save = () => run(async () => {
    if (!db || invalid || empty) return;
    const input = {
      measuredOn: parseDay(form.day), weightGrams: weight ?? undefined, bodyFatBP: fat ?? undefined, circumferences, notes: form.notes.trim(),
    };
    if (before) await correctReading(db, client, before.reading.id, input);
    else await recordBiometrics(db, client, input);
    tap('success');
    touch();
    void syncNow();
    router.back();
  });

  return (
    <Body keyboard>
      <Stack.Screen options={{ title: t(before ? 'measure.correct' : 'measure.title') }} />
      <Section>
        <DateRow first label={t('measure.date')} value={form.day} max={localDay()} onChange={(day) => { if (day) set({ day }); }} />
        <FieldRow label={t('measure.weight')} value={form.weight} onChangeText={(v) => set({ weight: v })} keyboardType="decimal-pad" suffix={unitLabel(units)} placeholder="0" />
        <FieldRow label={t('measure.bodyFat')} value={form.fat} onChangeText={(v) => set({ fat: v })} keyboardType="decimal-pad" suffix="%" placeholder="0" />
      </Section>

      <Section title={t('measure.sites')} footer={t('measure.sitesFooter')}>
        {places.map((s, i) => (
          <FieldRow key={s} first={i === 0} label={siteLabel(s, t)} value={form.sites[s] ?? ''}
            onChangeText={(v) => set({ sites: { ...form.sites, [s]: v } })} keyboardType="decimal-pad" suffix={unitLabel('cm')} placeholder="0" />
        ))}
      </Section>

      <Section>
        <FieldRow first label={t('measure.place')} value={place} onChangeText={(v) => setPlace([...v].slice(0, MAX_SITE_NAME).join(''))}
          placeholder={t('measure.placeHint')} autoCapitalize="none" />
      </Section>
      <View style={{ paddingHorizontal: space.lg, marginTop: space.sm }}>
        {taken ? <T variant="footnote" tone="label2" style={{ marginHorizontal: space.sm }}>{t('measure.placeTaken')}</T> : null}
        {key && !taken ? <Button label={t('measure.addPlace')} icon="plus" size="medium" onPress={addPlace} /> : null}
      </View>

      <Section>
        <FieldRow first label={t('measure.notes')} value={form.notes} onChangeText={(notes) => set({ notes })} placeholder={t('measure.notesHint')} />
      </Section>

      <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
        {invalid ? <T variant="footnote" tone="red" align="center">{t('measure.outOfRange')}</T> : null}
        <Button label={t(before ? 'measure.saveCorrection' : 'measure.save')} variant="filled" full busy={busy} disabled={invalid || empty} onPress={() => { void save(); }} />
      </View>
      <Spacer />
    </Body>
  );
}
