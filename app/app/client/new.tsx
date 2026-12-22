/**
 * Taking on a client, one step at a time: who they are, what they want, the
 * health screen, the waiver, where they start, and the first thing to do.
 *
 * Only the name is required. Everything after it can be skipped, because a
 * trainer with someone standing in front of them needs them on the roster in
 * seconds, and the profile's Intake card picks up whatever was skipped
 * (opening this screen again at the next missing step: `?client=&step=`).
 *
 * Each step is saved when Continue is tapped — locally and to the outbox in
 * one transaction, under ids minted here — so the flow works with no signal,
 * and closing it halfway loses nothing that was already confirmed.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { describeError } from '@/api/describe';
import { createClient, recordBiometrics, updateClient } from '@/features/actions';
import { draftFromForm, emptyForm, listGoals, saveGoal, SITES, type FormError, type GoalForm, type GoalKind } from '@/features/goals';
import {
  activeWaiver, birthInput, clearParq, INTAKE_STEPS, intakeProgress, parqComplete, parseBirthDate, publishWaiver,
  signWaiver, submitParq, type IntakeStep, type ParqAnswers,
} from '@/features/intake';
import { clientDetail, emailInUse } from '@/features/queries';
import { useT, type TKey } from '@/i18n';
import { useApp } from '@/state/app';
import { useAttempt } from '@/state/notice';
import {
  Banner, Body, Button, FieldRow, HStack, IconTile, ListRow, ProgressBar, Section, Spacer, T,
} from '@/ui/components';
import { parseBodyWeight, parseSite } from '@/features/measurements';
import { parseBodyFat, unitLabel } from '@/ui/format';
import { GoalFields, KindGrid } from '@/ui/goals';
import type { IconName } from '@/ui/icon';
import { ParqForm, WaiverForm, waiverReady, type WaiverDraft } from '@/ui/intake';
import { space, type Hue } from '@/ui/theme';

const STEP_ICON: Record<IntakeStep, { icon: IconName; hue: Hue }> = {
  contact: { icon: 'person', hue: 'tint' },
  goal: { icon: 'target', hue: 'indigo' },
  health: { icon: 'heartPulse', hue: 'red' },
  waiver: { icon: 'signature', hue: 'orange' },
  start: { icon: 'ruler', hue: 'teal' },
  first: { icon: 'flag', hue: 'green' },
};

interface Contact {
  fullName: string; phone: string; email: string; birth: string;
  emergencyName: string; emergencyPhone: string;
}

export default function IntakeScreen() {
  const params = useLocalSearchParams<{ client?: string; step?: IntakeStep }>();
  const { db, touch, syncNow, prefs } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const router = useRouter();

  const [clientId, setClientId] = useState<string | null>(params.client ?? null);
  const resuming = !!params.client;
  const [step, setStep] = useState<IntakeStep>(params.step && INTAKE_STEPS.includes(params.step) ? params.step : 'contact');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [contact, setContact] = useState<Contact>({ fullName: '', phone: '', email: '', birth: '', emergencyName: '', emergencyPhone: '' });
  const [savedContact, setSavedContact] = useState<Contact | null>(null);
  const [goal, setGoal] = useState<GoalForm | null>(null);
  const [goalError, setGoalError] = useState<FormError | null>(null);
  const [hasGoal, setHasGoal] = useState(false);
  const [parq, setParq] = useState<ParqAnswers>({});
  const [cleared, setCleared] = useState(false);
  const [waiver, setWaiver] = useState<WaiverDraft>({
    waiverId: null, title: t('intake.waiver.defaultTitle'), body: t('intake.waiver.defaultBody'),
    version: null, agreed: false, signedName: '', strokes: [],
  });
  const attempt = useAttempt();
  const [weight, setWeight] = useState('');
  const [bodyFat, setBodyFat] = useState('');
  const [sites, setSites] = useState<Record<(typeof SITES)[number], string>>({ waist: '', hips: '', chest: '', arm: '', thigh: '' });

  // Resuming: start from what is on file, so Continue on an unchanged
  // contact page writes nothing.
  useEffect(() => {
    if (!db || !params.client) return;
    void attempt(async () => {
      const c = await clientDetail(db, params.client!);
      if (!c) return;
      const loaded: Contact = {
        fullName: c.fullName, phone: c.phone ?? '', email: c.email ?? '',
        birth: birthInput(c.dateOfBirth),
        emergencyName: c.emergencyContactName ?? '', emergencyPhone: c.emergencyContactPhone ?? '',
      };
      setContact(loaded);
      setSavedContact(loaded);
      setWaiver((w) => ({ ...w, signedName: w.signedName || c.fullName }));
      setHasGoal((await listGoals(db, params.client!)).some((g) => g.status === 'active'));
    });
  }, [db, params.client, attempt]);

  // The practice's waiver, when it has one: the client signs that text.
  useEffect(() => {
    if (!db) return;
    void attempt(async () => {
      const w = await activeWaiver(db);
      if (w) setWaiver((d) => ({ ...d, waiverId: w.id, title: w.title, body: w.body, version: w.version }));
    });
  }, [db, attempt]);

  const index = INTAKE_STEPS.indexOf(step);
  const total = INTAKE_STEPS.length;

  /** The next step still to do; a resumed intake skips what is on file. */
  const advance = useCallback(async (id: string | null = clientId) => {
    setError(null);
    let next = INTAKE_STEPS[index + 1] ?? null;
    if (db && id && resuming) {
      // Unread, every step is offered again, which only costs a tap.
      const progress = await intakeProgress(db, id).catch(() => null);
      while (progress && next && next !== 'first' && progress.done[next]) next = INTAKE_STEPS[INTAKE_STEPS.indexOf(next) + 1] ?? null;
    }
    if (next) setStep(next);
    else finish(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, clientId, index, resuming]);

  const finish = (id: string | null = clientId) => {
    touch();
    void syncNow();
    // Replaced rather than pushed, so backing out of the profile does not
    // return to a form that has already been submitted.
    if (id) {
      if (resuming) router.back();
      else router.replace({ pathname: '/client/[id]', params: { id } });
    } else router.back();
  };

  const run = async (work: () => Promise<string | null | void>) => {
    if (!db) return;
    setBusy(true);
    setError(null);
    try {
      const id = await work();
      touch();
      await advance(typeof id === 'string' ? id : clientId);
    } catch (cause) {
      setError(describeError(cause, i18n));
    } finally {
      setBusy(false);
    }
  };

  /* ───────────────────────────── saving each step ───────────────────────────── */

  const birth = parseBirthDate(contact.birth);
  const saveContact = () => run(async () => {
    if (birth === null) throw new Error(t('intake.contact.birthInvalid'));
    if (await emailInUse(db!, contact.email, clientId)) throw new Error(t('editClient.emailTaken'));
    if (!clientId) {
      const id = await createClient(db!, contact.fullName.trim(), {
        phone: contact.phone, email: contact.email, dateOfBirth: birth,
        emergencyContactName: contact.emergencyName, emergencyContactPhone: contact.emergencyPhone,
      });
      setClientId(id);
      setSavedContact(contact);
      setWaiver((w) => ({ ...w, signedName: w.signedName || contact.fullName.trim() }));
      return id;
    }
    // Only what changed: a resumed intake must not overwrite an edit made
    // on another device to a field nobody touched here.
    const before = savedContact;
    const changed = (k: keyof Contact) => !before || before[k].trim() !== contact[k].trim();
    const patch: Parameters<typeof updateClient>[2] = {};
    if (changed('fullName')) patch.fullName = contact.fullName.trim();
    if (changed('phone')) patch.phone = contact.phone.trim() || null;
    if (changed('email')) patch.email = contact.email.trim() || null;
    if (changed('birth')) patch.dateOfBirth = birth ?? null;
    if (changed('emergencyName')) patch.emergencyContactName = contact.emergencyName.trim() || null;
    if (changed('emergencyPhone')) patch.emergencyContactPhone = contact.emergencyPhone.trim() || null;
    if (Object.keys(patch).length > 0) await updateClient(db!, clientId, patch);
    setSavedContact(contact);
    return clientId;
  });

  const pickKind = (kind: GoalKind) => {
    setGoal(goal?.kind === kind ? null : emptyForm(kind));
    setGoalError(null);
  };
  const saveGoalStep = () => {
    if (!goal || !clientId) { void advance(); return; }
    const checked = draftFromForm(goal, clientId, prefs.units, t);
    if ('error' in checked) { setGoalError(checked.error); return; }
    void run(async () => { await saveGoal(db!, checked.draft); setHasGoal(true); });
  };

  const saveHealth = () => run(async () => {
    if (!clientId) return;
    const id = await submitParq(db!, clientId, parq);
    if (cleared) await clearParq(db!, { id, clientId });
  });

  const saveWaiver = () => run(async () => {
    if (!clientId) return;
    // The practice's first waiver is published as it is first signed, so a
    // trainer setting up on the gym floor never has to stop and write one.
    const waiverId = waiver.waiverId ?? await publishWaiver(db!, waiver.title, waiver.body);
    if (!waiver.waiverId) setWaiver((w) => ({ ...w, waiverId, version: 1 }));
    await signWaiver(db!, { clientId, waiverId, signedName: waiver.signedName, strokes: waiver.strokes });
  });

  const grams = weight.trim() === '' ? undefined : parseBodyWeight(weight, prefs.units);
  const fat = bodyFat.trim() === '' ? undefined : parseBodyFat(bodyFat);
  const circumferences = useMemo(() => {
    const out: Record<string, number> = {};
    let bad = false;
    for (const site of SITES) {
      if (sites[site].trim() === '') continue;
      const mm = parseSite(sites[site]);
      if (mm === null) bad = true; else out[site] = mm;
    }
    return bad ? null : out;
  }, [sites]);
  const startInvalid = grams === null || fat === null || circumferences === null;
  const startEmpty = grams === undefined && fat === undefined && circumferences !== null && Object.keys(circumferences).length === 0;
  const saveStart = () => {
    if (startEmpty) { void advance(); return; }
    void run(async () => {
      if (!clientId || startInvalid) return;
      await recordBiometrics(db!, clientId, {
        weightGrams: grams ?? undefined, bodyFatBP: fat ?? undefined, circumferences: circumferences ?? {},
      });
    });
  };

  /* ───────────────────────────── layout ───────────────────────────── */

  const firstName = contact.fullName.trim().split(' ')[0] ?? '';
  const canSkip = step !== 'contact' && step !== 'first';

  const footer = (() => {
    switch (step) {
      case 'contact':
        return <Button label={t('intake.continue')} variant="filled" full busy={busy} disabled={contact.fullName.trim() === '' || birth === null} onPress={() => { void saveContact(); }} />;
      case 'goal':
        return <Button label={t('intake.continue')} variant="filled" full busy={busy} onPress={saveGoalStep} />;
      case 'health':
        return <Button label={t('intake.parq.save')} variant="filled" full busy={busy} disabled={!parqComplete(parq)} onPress={() => { void saveHealth(); }} />;
      case 'waiver':
        return <Button label={t('intake.waiver.sign')} variant="filled" full busy={busy} disabled={!waiverReady(waiver)} onPress={() => { void saveWaiver(); }} />;
      case 'start':
        return <Button label={t('intake.continue')} variant="filled" full busy={busy} disabled={startInvalid} onPress={saveStart} />;
      case 'first':
        return <Button label={t('intake.first.done')} variant="gray" full onPress={() => finish()} />;
    }
  })();

  return (
    <>
      <Stack.Screen options={{ title: resuming ? t('intake.resumeTitle') : t('intake.newTitle') }} />
      <Body keyboard>
        <HStack justify="space-between" style={{ paddingHorizontal: space.sm, minHeight: 44 }}>
          {index > 0 && step !== 'first' && !(resuming && params.step === step)
            ? <Button label={t('common.back')} icon="chevronLeft" variant="plain" size="medium" onPress={() => setStep(INTAKE_STEPS[index - 1]!)} />
            : <View style={{ width: 44 }} />}
          <T variant="footnote" tone="label2" weight="600">{t('intake.stepOf', { n: index + 1, total })}</T>
          {canSkip
            ? <Button label={t('intake.skip')} variant="plain" size="medium" onPress={() => { void advance(); }} />
            : <View style={{ width: 44 }} />}
        </HStack>
        <View style={{ paddingHorizontal: space.xl, marginTop: space.xs }}>
          <ProgressBar value={(index + 1) / total} />
        </View>
        <View style={{ paddingHorizontal: space.xl, marginTop: space.xl }}>
          <IconTile icon={STEP_ICON[step].icon} hue={STEP_ICON[step].hue} size={48} />
          <Spacer size={space.md} />
          <T variant="title1">{t(`intake.steps.${step}.title` as TKey)}</T>
          <T variant="subhead" tone="label2" style={{ marginTop: 4 }}>{t(`intake.steps.${step}.body` as TKey)}</T>
        </View>

        {error ? <Banner message={error} tone="red" style={{ marginHorizontal: space.lg, marginTop: space.lg }} /> : null}

        {step === 'contact' ? (
          <>
            <Section footer={t('intake.savedOffline')}>
              <FieldRow first label={t('intake.contact.name')} value={contact.fullName} onChangeText={(fullName) => setContact({ ...contact, fullName })} autoCapitalize="words" placeholder={t('intake.contact.required')} />
              <FieldRow label={t('intake.contact.phone')} value={contact.phone} onChangeText={(phone) => setContact({ ...contact, phone })} keyboardType="phone-pad" figures placeholder={t('intake.contact.phoneHint')} />
              <FieldRow label={t('intake.contact.email')} value={contact.email} onChangeText={(email) => setContact({ ...contact, email })} keyboardType="email-address" autoCapitalize="none" placeholder={t('intake.contact.emailHint')} />
              <FieldRow label={t('intake.contact.birth')} value={contact.birth} onChangeText={(b) => setContact({ ...contact, birth: b })} keyboardType="numbers-and-punctuation" autoCapitalize="none" placeholder={t('intake.contact.birthHint')} />
            </Section>
            {birth === null ? <T variant="footnote" tone="red" style={{ marginHorizontal: space.xxl, marginTop: space.sm }}>{t('intake.contact.birthInvalid')}</T> : null}
            <Section title={t('intake.contact.emergency')} footer={t('intake.contact.emergencyFooter')}>
              <FieldRow first label={t('intake.contact.emergencyName')} value={contact.emergencyName} onChangeText={(emergencyName) => setContact({ ...contact, emergencyName })} autoCapitalize="words" />
              <FieldRow label={t('intake.contact.emergencyPhone')} value={contact.emergencyPhone} onChangeText={(emergencyPhone) => setContact({ ...contact, emergencyPhone })} keyboardType="phone-pad" figures />
            </Section>
          </>
        ) : null}

        {step === 'goal' ? (
          hasGoal && !goal ? (
            <Banner style={{ marginHorizontal: space.lg, marginTop: space.xl }} tone="indigo" icon="target" message={t('intake.goal.already', { name: firstName })} />
          ) : (
            <>
              <Spacer size={space.lg} />
              <KindGrid value={goal?.kind ?? null} onChange={pickKind} />
              {goal ? <GoalFields form={goal} onChange={(f) => { setGoal(f); setGoalError(null); }} units={prefs.units} clientId={clientId} /> : null}
              {goalError ? <Banner style={{ marginHorizontal: space.lg, marginTop: space.lg }} tone="red" message={t(`goals.invalid.${goalError}` as TKey)} /> : null}
            </>
          )
        ) : null}

        {step === 'health' ? <ParqForm answers={parq} onChange={setParq} cleared={cleared} onCleared={setCleared} /> : null}

        {step === 'waiver' ? <WaiverForm draft={waiver} onChange={setWaiver} /> : null}

        {step === 'start' ? (
          <>
            <Section>
              <FieldRow first label={t('intake.start.weight')} value={weight} onChangeText={setWeight} keyboardType="decimal-pad" placeholder="0" suffix={unitLabel(prefs.units)} />
              <FieldRow label={t('intake.start.bodyFat')} value={bodyFat} onChangeText={setBodyFat} keyboardType="decimal-pad" placeholder="0" suffix="%" />
            </Section>
            <Section title={t('intake.start.circumferences')} footer={t('intake.start.circumferencesFooter')}>
              {SITES.map((site, i) => (
                <FieldRow key={site} first={i === 0} label={t(`intake.start.${site}` as TKey)} value={sites[site]}
                  onChangeText={(v) => setSites({ ...sites, [site]: v })} keyboardType="decimal-pad" placeholder="0" suffix={unitLabel('cm')} />
              ))}
            </Section>
            {startInvalid ? <T variant="footnote" tone="red" style={{ marginHorizontal: space.xxl, marginTop: space.sm }}>{t('intake.start.invalid')}</T> : null}
          </>
        ) : null}

        {step === 'first' && clientId ? (
          <Section>
            <ListRow first icon="cart" hue="green" title={t('intake.first.sell')} subtitle={t('intake.first.sellHint')}
              onPress={() => { finish(); router.push({ pathname: '/sell-package', params: { client: clientId, name: contact.fullName.trim() } }); }} />
            <ListRow icon="programs" hue="tint" title={t('intake.first.assign')} subtitle={t('intake.first.assignHint')}
              onPress={() => { finish(); router.push({ pathname: '/program/assign', params: { client: clientId } }); }} />
            <ListRow icon="calendar" hue="indigo" title={t('intake.first.book')} subtitle={t('intake.first.bookHint')}
              onPress={() => { finish(); router.push({ pathname: '/session/new', params: { client: clientId } }); }} />
          </Section>
        ) : null}

        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>{footer}</View>
        <Spacer />
      </Body>
    </>
  );
}
