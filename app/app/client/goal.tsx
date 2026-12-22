/**
 * Setting or editing a client's goal.
 *
 * Two steps for a new goal: what they want, in their words (big cards), then
 * the numbers that make it measurable — the inputs change with the measure,
 * so a strength goal asks for the lift and a run asks for the distance. A
 * title writes itself from the numbers ("Lose 6 kg", "Back Squat 100 kg").
 *
 * Saved offline like everything else: the goal is on the profile the moment
 * Save is tapped, and reaches the server with the next sync.
 */

import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import {
  draftFromForm, emptyForm, formFromGoal, goalById, kindInfo, saveGoal,
  type FormError, type GoalForm, type GoalKind,
} from '@/features/goals';
import { useT, type TKey } from '@/i18n';
import { useApp, useQuery } from '@/state/app';
import { useAction } from '@/state/notice';
import { Banner, Body, Button, HStack, IconTile, Section, Spacer, T, VStack } from '@/ui/components';
import { GoalFields, KindGrid } from '@/ui/goals';
import { space } from '@/ui/theme';

export default function GoalScreen() {
  const params = useLocalSearchParams<{ client: string; goal?: string; kind?: GoalKind }>();
  const { db, prefs, touch, syncNow } = useApp();
  const { t } = useT();
  const router = useRouter();

  const existing = useQuery((d) => (params.goal ? goalById(d, params.goal) : Promise.resolve(null)), [params.goal]);
  const [form, setForm] = useState<GoalForm | null>(params.kind ? emptyForm(params.kind) : null);
  const [choosing, setChoosing] = useState(!params.goal && !params.kind);
  const [error, setError] = useState<FormError | null>(null);
  const { busy, run } = useAction();

  // An existing goal opens with its own numbers, once it has loaded.
  useEffect(() => {
    if (existing.data && !form) setForm(formFromGoal(existing.data, prefs.units));
  }, [existing.data, form, prefs.units]);

  const pick = (kind: GoalKind) => {
    // Changing the kind of a goal being edited keeps its numbers when the
    // new kind measures the same way; otherwise it starts the form afresh.
    if (form && kindInfo(kind).metrics.includes(form.metric)) setForm({ ...form, kind, titleTouched: form.titleTouched });
    else setForm({ ...emptyForm(kind), startsOn: form?.startsOn ?? emptyForm(kind).startsOn });
    setChoosing(false);
    setError(null);
  };

  const save = () => run(async () => {
    if (!db || !form) return;
    const result = draftFromForm(form, params.client, prefs.units, t, params.goal);
    if ('error' in result) { setError(result.error); return; }
    const draft = result.draft;
    // A latest result left as it was keeps the day it was recorded.
    if (existing.data && draft.currentValue === existing.data.currentValue) draft.currentOn = existing.data.currentOn;
    await saveGoal(db, draft);
    touch();
    void syncNow();
    router.back();
  });

  const title = params.goal ? t('goals.editGoal') : t('goals.newGoal');

  if (choosing || !form) {
    if (params.goal && !form) {
      return <><Stack.Screen options={{ title }} /><Body><Spacer /></Body></>;
    }
    return (
      <>
        <Stack.Screen options={{ title }} />
        <Body>
          <VStack gap={space.xs} style={{ marginHorizontal: space.xl, marginBottom: space.lg }}>
            <T variant="title2" weight="700">{t('goals.pickTitle')}</T>
            <T variant="subhead" tone="label2">{t('goals.pickHint')}</T>
          </VStack>
          <KindGrid value={form?.kind ?? null} onChange={pick} />
        </Body>
      </>
    );
  }

  const info = kindInfo(form.kind);
  return (
    <>
      <Stack.Screen options={{ title }} />
      <Body keyboard>
        <Section plain>
          <HStack gap={space.md}>
            <IconTile icon={info.icon} hue={info.hue} size={44} />
            <VStack gap={0} style={{ flex: 1 }}>
              <T variant="headline">{t(`goals.kinds.${form.kind}.title` as TKey)}</T>
              <T variant="footnote" tone="label2">{t(`goals.kinds.${form.kind}.blurb` as TKey)}</T>
            </VStack>
            <Button label={t('goals.change')} variant="gray" size="small" onPress={() => setChoosing(true)} />
          </HStack>
        </Section>

        <GoalFields form={form} onChange={(f) => { setForm(f); setError(null); }} units={prefs.units} clientId={params.client} />

        {error ? (
          <Banner style={{ marginHorizontal: space.lg, marginTop: space.lg }} tone="red" message={t(`goals.invalid.${error}` as TKey)} />
        ) : null}

        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>
          <Button label={t('goals.save')} variant="filled" full busy={busy} onPress={() => { void save(); }} />
        </View>
      </Body>
    </>
  );
}
