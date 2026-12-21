/**
 * Adding a client.
 *
 * Only the name is required. PAR-Q, waiver, a package and a programme are
 * all things a trainer does sitting down later; making any of them required
 * here would mean the person standing in front of them cannot be added.
 * A goal and a starting weight are offered because they are what the first
 * conversation is about — and the goal is a real goal, with a target and a
 * date, not a line in the notes, so their progress shows from day one.
 */

import React, { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';

import { createClient, recordBiometrics } from '@/features/actions';
import { draftFromForm, emptyForm, saveGoal, type FormError, type GoalForm, type GoalKind } from '@/features/goals';
import { useT, type TKey } from '@/i18n';
import { useApp } from '@/state/app';
import { Banner, Body, Button, FieldRow, Section, Spacer, T } from '@/ui/components';
import { parseLoad } from '@/ui/format';
import { GoalFields, KindGrid } from '@/ui/goals';
import { space } from '@/ui/theme';

export default function NewClientScreen() {
  const { db, touch, syncNow, prefs } = useApp();
  const { t } = useT();
  const router = useRouter();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [weight, setWeight] = useState('');
  const [goal, setGoal] = useState<GoalForm | null>(null);
  const [goalError, setGoalError] = useState<FormError | null>(null);
  const [busy, setBusy] = useState(false);

  // Tapping the chosen kind again clears it: a goal is offered, not required.
  const pickKind = (kind: GoalKind) => {
    setGoal(goal?.kind === kind ? null : emptyForm(kind));
    setGoalError(null);
  };

  const save = async () => {
    if (!db || fullName.trim() === '') return;
    // The goal is checked before anything is written, so a mistyped target
    // never leaves a client added without the goal the trainer meant to set.
    // The client's id is not known yet; it is filled in once they exist.
    const checked = goal ? draftFromForm(goal, '', prefs.units, t) : null;
    if (checked && 'error' in checked) { setGoalError(checked.error); return; }

    setBusy(true);
    const id = await createClient(db, fullName.trim(), {
      email: email.trim() || undefined,
      phone: phone.trim() || undefined,
    });
    const grams = parseLoad(weight, prefs.units);
    if (grams !== null) await recordBiometrics(db, id, { weightGrams: grams });
    if (checked) await saveGoal(db, { ...checked.draft, clientId: id });
    touch();
    void syncNow();
    setBusy(false);
    // Replaced rather than pushed, so backing out of the profile does not
    // return to a form that has already been submitted.
    router.replace({ pathname: '/client/[id]', params: { id } });
  };

  return (
    <Body keyboard>
      <Section footer="They're saved the moment you tap Add — with or without signal.">
        <FieldRow first label="Name" value={fullName} onChangeText={setFullName} autoCapitalize="words" placeholder="Required" />
        <FieldRow label="Phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="For WhatsApp & SMS" />
        <FieldRow label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" placeholder="For invoice links" />
      </Section>
      <Section title="Starting Point" footer="Optional. The weight starts their progress chart, and a weight goal starts from it.">
        <FieldRow first label="Weight" value={weight} onChangeText={setWeight} keyboardType="decimal-pad" placeholder="0" suffix={prefs.units} />
      </Section>

      <View style={{ marginHorizontal: space.xl, marginTop: space.xl, marginBottom: space.md, gap: 2 }}>
        <T variant="title3" weight="700">{t('goals.pickTitle')}</T>
        <T variant="footnote" tone="label2">{t('goals.pickHint')}</T>
      </View>
      <KindGrid value={goal?.kind ?? null} onChange={pickKind} />
      {goal ? (
        <GoalFields form={goal} onChange={(f) => { setGoal(f); setGoalError(null); }} units={prefs.units} clientId={null} />
      ) : null}
      {goalError ? (
        <Banner style={{ marginHorizontal: space.lg, marginTop: space.lg }} tone="red" message={t(`goals.invalid.${goalError}` as TKey)} />
      ) : null}

      <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>
        <Button label="Add Client" variant="filled" full onPress={() => { void save(); }} disabled={fullName.trim() === ''} busy={busy} />
      </View>
      <Spacer />
    </Body>
  );
}
