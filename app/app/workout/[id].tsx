/**
 * The floor logger.
 *
 * Everything here is one tap or one nudge. The trainer is standing next to a
 * loaded bar with a client waiting, so the screen holds one exercise at a time
 * and the numbers are large enough to read from arm's length.
 *
 * When the workout follows a programme, it opens on the planned day: the
 * exercises in order, the prescribed sets laid out as rows waiting to be
 * ticked, and a load suggested from last time by double progression — shown
 * with its reason, never applied silently.
 *
 * "Repeat last time" writes last session's working sets in as *logged but not
 * completed* — visible, greyed, and waiting for a tap. Prefilled numbers that
 * counted as performed would put lifts in a client's history that never
 * happened, which is the one thing a training log must never do. Planned rows
 * follow the same rule: nothing is logged until it is ticked.
 *
 * When the plan meets the floor, the floor wins for the day: an exercise can be
 * swapped for another and keeps its sets, reps and rest; a set can be edited
 * or deleted where it stands; a set and an exercise can each carry a note.
 * The rules live in features/logger.ts.
 *
 * An exercise that a current injury says to avoid — its movement pattern or
 * the exercise by name — is flagged in the strip, warned about on its card
 * and marked in the exercise picker. Flagged, never blocked: the trainer may
 * have a lighter variation cleared, and is the one who decides.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { cloneLastSession, completeWorkout, logSet, type SetInput } from '@/features/actions';
import { isPersonalRecord } from '@/features/insights';
import {
  buildSlots, deleteSet, lastExerciseNote, lastSwap, nextSetIndex, noteExercise, restoreSet, setsDone,
  slotRecords, swapExercise, updateSet, type RemovedSet,
} from '@/features/logger';
import { contraindications, currentInjuries, exerciseWarnings } from '@/features/notes';
import { workoutPlan } from '@/features/programs';
import { previousSets, searchExercises, workoutSets, type LoggedSet } from '@/features/queries';
import { PATTERN_LABEL } from '@/features/library';
import { fromUnits, plates, suggest, toUnits, increment, warmups } from '@/features/training';
import { useApp, useQuery } from '@/state/app';
import { useAttempt } from '@/state/notice';
import {
  Banner, Body, Button, Card, EmptyState, HStack, IconButton, ListRow, SearchField, Section,
  Spacer, Stepper, T, Tag, tap, VStack,
} from '@/ui/components';
import { Icon } from '@/ui/icon';
import { ExerciseNoteEditor, SetEditor, SetRow, stepLoad, SwapPicker } from '@/ui/logger';
import { InjuryWarning } from '@/ui/notes';
import { RestTimer } from '@/ui/rest-timer';
import { useT } from '@/i18n';
import { shipped } from '@/i18n/library';
import { ActionSheet, type SheetAction } from '@/ui/sheet';
import { by, load as formatLoad, repRange, rest as formatRest, rpe as formatRpe, unitLabel } from '@/ui/format';
import { HeaderSide } from '@/ui/header';
import { makeStyles, radius, space, TOUCH, TOUCH_FLOOR, useTheme, wash, type Palette } from '@/ui/theme';

const RPES = [6, 7, 8, 9, 10];

export default function WorkoutScreen() {
  const params = useLocalSearchParams<{ id: string; client?: string; name?: string }>();
  const workoutId = params.id;
  const { db, touch, syncNow, prefs } = useApp();
  const router = useRouter();
  const { c } = useTheme();
  const s = useStyles();
  const units = prefs.units;
  const { t, date, number } = useT();

  const meta = useQuery((d) => d.selectOne<{ clientId: string; name: string; status: string; startedAt: string | null }>(
    `SELECT w.client_id AS clientId, c.full_name AS name, w.status, w.created_at AS startedAt
       FROM workout_sessions w JOIN clients c ON c.id = w.client_id WHERE w.id = ?`, [workoutId]), [workoutId]);
  const clientId = params.client ?? meta.data?.clientId ?? '';
  const clientName = params.name ?? meta.data?.name ?? t('titles.workout');

  const plan = useQuery((d) => workoutPlan(d, workoutId), [workoutId]);
  const sets = useQuery((d) => workoutSets(d, workoutId), [workoutId]);
  const records = useQuery((d) => slotRecords(d, workoutId), [workoutId]);
  const attempt = useAttempt();
  const [extra, setExtra] = useState<{ id: string; name: string }[]>([]);
  /** The slot being worked in, by its id. */
  const [current, setCurrent] = useState<string | null>(null);
  const [swapping, setSwapping] = useState(false);
  const [menu, setMenu] = useState(false);
  const [noting, setNoting] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [removed, setRemoved] = useState<RemovedSet | null>(null);
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState('');
  const results = useQuery((d) => (picking ? searchExercises(d, search, 30) : Promise.resolve([])), [picking, search]);

  const [loadValue, setLoadValue] = useState(0);
  const [reps, setReps] = useState(8);
  const [rpe, setRpe] = useState<number | null>(null);
  const [rest, setRest] = useState<{ endsAt: number; total: number } | null>(null);
  const [pr, setPr] = useState<string | null>(null);
  const [showPlates, setShowPlates] = useState(false);
  const [confirmFinish, setConfirmFinish] = useState(false);
  const [startedAt] = useState(() => Date.now());

  const all = sets.data ?? [];

  /** The exercises in play: the plan's, in order, then any added on the floor. */
  const slots = useMemo(
    () => buildSlots(plan.data?.day.prescriptions ?? [], sets.data ?? [], records.data ?? [], extra),
    [plan.data, sets.data, records.data, extra],
  );

  const injuries = useQuery((d) => (clientId ? currentInjuries(d, clientId) : Promise.resolve([])), [clientId]);
  const slotIds = slots.map((x) => x.exerciseId).join(',');
  const warnings = useQuery((d) => exerciseWarnings(d, clientId, slotIds ? slotIds.split(',') : []),
    [clientId, slotIds, injuries.data]);
  const pickerWarnings = useMemo(
    () => contraindications(injuries.data ?? [], (results.data ?? []).map((e) => ({ id: e.id, category: e.category || null }))),
    [injuries.data, results.data],
  );

  const active = slots.find((x) => x.id === current)
    ?? slots.find((x) => setsDone(x) < (x.rx?.target_sets ?? 1)) ?? slots[0] ?? null;

  const last = useQuery((d) => (active && clientId
    ? previousSets(d, clientId, active.exerciseId, workoutId)
    : Promise.resolve([] as LoggedSet[])), [active?.exerciseId, clientId, workoutId]);
  const lastNote = useQuery((d) => (active && clientId
    ? lastExerciseNote(d, clientId, active.exerciseId, workoutId) : Promise.resolve(null)), [active?.exerciseId, clientId, workoutId]);
  const swapBefore = useQuery((d) => (active?.rx && clientId
    ? lastSwap(d, clientId, active.id, workoutId) : Promise.resolve(null)), [active?.id, clientId, workoutId]);
  const category = useQuery((d) => (active
    ? d.selectOne<{ category: string | null }>(`SELECT category FROM exercises WHERE id = ?`, [active.exerciseId])
    : Promise.resolve(null)), [active?.exerciseId]);

  // The prescribed load is for the prescribed lift: 100 kg on the squat says
  // nothing about the leg press standing in for it.
  const targetLoad = active && !active.swappedFrom ? active.rx?.target_load_grams : null;

  const tip = useMemo(() => active ? suggest({
    previous: last.data ?? [],
    repsMin: active.rx?.target_reps_min, repsMax: active.rx?.target_reps_max,
    targetLoadGrams: targetLoad, category: category.data?.category, units,
  }) : null, [active, targetLoad, last.data, category.data, units]);

  const mine = active?.sets ?? [];
  const working = mine.filter((st) => st.isWarmup !== 1);
  const nextIndex = active ? nextSetIndex(all, active.exerciseId) : 1;
  const mixed = mine.some((x) => x.exerciseId !== active?.exerciseId);
  const started = mine.some((st) => st.completed === 1);
  const planned = Math.max(0, (active?.rx?.target_sets ?? 0) - working.length);

  // When the exercise changes, prefill from the suggestion, else last time, else the prescription.
  useEffect(() => {
    if (!active) return;
    const lastWorking = (last.data ?? []).filter((x) => x.completed === 1);
    const grams = tip?.loadGrams ?? lastWorking.at(-1)?.loadGrams ?? targetLoad ?? 0;
    setLoadValue(toUnits(grams ?? 0, units));
    setReps(tip?.reps ?? active.rx?.target_reps_min ?? lastWorking.at(-1)?.reps ?? 8);
    setRpe(active.rx?.target_rpe_tenths ? active.rx.target_rpe_tenths / 10 : null);
    setShowPlates(false);
  }, [active?.exerciseId, tip?.loadGrams]); // eslint-disable-line react-hooks/exhaustive-deps

  // What was open belongs to the slot it was opened on.
  useEffect(() => { setSwapping(false); setNoting(false); setEditing(null); }, [active?.id]);

  // The offer to undo a deletion does not stay for the rest of the workout.
  useEffect(() => {
    if (!removed) return undefined;
    const timer = setTimeout(() => setRemoved(null), 10_000);
    return () => clearTimeout(timer);
  }, [removed]);

  const after = () => { touch(); sets.reload(); records.reload(); void syncNow(); };

  const startRest = () => {
    const seconds = active?.rx?.rest_seconds ?? prefs.restSeconds;
    if (seconds > 0) setRest({ endsAt: Date.now() + seconds * 1000, total: seconds });
  };

  const checkPr = async (exercise: { id: string; name: string }, loadGrams: number, r: number) => {
    if (!db || !clientId) return;
    // The set is saved whether or not it can be compared with the others.
    const result = await isPersonalRecord(db, clientId, exercise.id, workoutId, loadGrams, r).catch(() => null);
    if (result && (result.e1rm || result.load)) {
      tap('success');
      setPr(t(result.load ? 'floor.heaviest' : 'floor.bestMax', { lift: shipped(exercise.name), set: `${formatLoad(loadGrams, units)} × ${r}` }));
      setTimeout(() => setPr(null), 6000);
    }
  };

  const logNew = (index = nextIndex, warmup = false, values?: { loadGrams: number; reps: number }) => attempt(async () => {
    if (!db || !active) return;
    const grams = values?.loadGrams ?? fromUnits(loadValue, units);
    const r = values?.reps ?? reps;
    await logSet(db, workoutId, active.exerciseId, index, {
      reps: r, loadGrams: grams, rpeTenths: warmup || rpe == null ? null : Math.round(rpe * 10),
      isWarmup: warmup, completed: true, programExerciseId: active.rx?.id ?? null,
    });
    tap('success');
    after();
    if (!warmup) { startRest(); void checkPr({ id: active.exerciseId, name: active.name }, grams, r); }
  });

  /** Ticking a set toggles whether it was performed; a cloned set is confirmed by the same tap. */
  const toggle = (set: LoggedSet) => attempt(async () => {
    if (!db) return;
    const completing = set.completed !== 1;
    await updateSet(db, workoutId, set.id, { completed: completing });
    if (completing) tap('success');
    after();
    if (completing && set.isWarmup !== 1) { startRest(); if (set.loadGrams && set.reps) void checkPr({ id: set.exerciseId, name: set.exerciseName }, set.loadGrams, set.reps); }
  });

  const clone = () => attempt(async () => {
    if (!db || !active || !clientId) return;
    await cloneLastSession(db, workoutId, clientId, active.exerciseId, active.rx?.id ?? null);
    after();
  });

  const removeSet = (set: LoggedSet) => attempt(async () => {
    if (!db) return;
    tap('select');
    setRemoved(await deleteSet(db, workoutId, set.id));
    setEditing(null);
    after();
  });

  /**
   * Holds the screen on this exercise. Left to itself it moves on once the
   * prescribed sets are ticked, which would close a note half typed.
   */
  const stay = () => { if (active) setCurrent(active.id); };

  const saveSet = (set: LoggedSet, change: SetInput) => attempt(async () => {
    if (!db) return;
    await updateSet(db, workoutId, set.id, change);
    // Only now: if it could not be saved, what was typed is still there.
    setEditing(null);
    after();
  });

  const undoRemove = () => attempt(async () => {
    if (!db || !removed) return;
    await restoreSet(db, removed);
    setRemoved(null);
    after();
  });

  /**
   * Puts another exercise in this slot. One added on the floor has no
   * prescription to keep, so it is simply replaced, and its note goes along.
   */
  const swapTo = (id: string, name: string) => attempt(async () => {
    if (!db || !active) return;
    if (active.rx) {
      setCurrent(active.id);
      await swapExercise(db, workoutId, active, id);
    } else {
      for (const set of active.sets) await deleteSet(db, workoutId, set.id);
      if (active.note) {
        await noteExercise(db, workoutId, { id, exerciseId: id }, active.note);
        await noteExercise(db, workoutId, active, '');
      }
      setExtra((e) => [...e.filter((x) => x.id !== active.exerciseId), { id, name }]);
      setCurrent(id);
    }
    tap('success');
    setSwapping(false);
    after();
  });

  const openSwap = () => { stay(); setPicking(false); setSwapping(true); };

  const saveNote = (text: string) => attempt(async () => {
    if (!db || !active) return;
    if (text.trim() !== active.note) await noteExercise(db, workoutId, active, text);
    setNoting(false);
    after();
  });

  const addWarmups = () => attempt(async () => {
    if (!db || !active) return;
    const ramp = warmups(fromUnits(loadValue, units), units);
    // Warm-ups go in ahead of the working sets as logged-but-not-completed rows.
    let index = nextIndex;
    for (const w of ramp) {
      await logSet(db, workoutId, active.exerciseId, index++, {
        reps: w.reps, loadGrams: w.loadGrams, isWarmup: true, completed: false, programExerciseId: active.rx?.id ?? null,
      });
    }
    after();
  });

  const finish = () => attempt(async () => {
    if (!db) return;
    await completeWorkout(db, workoutId);
    tap('success');
    touch();
    void syncNow();
    router.replace({
      pathname: '/workout/summary',
      params: { id: workoutId, name: clientName, minutes: String(Math.max(1, Math.round((Date.now() - startedAt) / 60_000))) },
    });
  });

  const pick = (id: string, name: string) => {
    const already = slots.find((x) => x.exerciseId === id);
    if (!already) setExtra((e) => [...e, { id, name }]);
    setCurrent(already?.id ?? id);
    setPicking(false);
    setSearch('');
  };

  const doneSets = all.filter((x) => x.completed === 1 && x.isWarmup !== 1);
  const volume = doneSets.reduce((n, x) => n + (x.reps ?? 0) * (x.loadGrams ?? 0), 0);
  const step = toUnits(increment(category.data?.category, units), units) / (units === 'kg' ? 2 : 1);
  const plateLoad = plates(fromUnits(loadValue, units), units);

  // An exercise added on the floor and already done is its own record; there
  // is nothing prescribed for another to stand in for.
  const canSwap = !!active && (!!active.rx || !started);
  const offered = swapBefore.data && active && !active.swappedFrom && !started
    && !slots.some((x) => x.exerciseId === swapBefore.data?.id) ? swapBefore.data : null;
  const menuActions: SheetAction[] = active ? [
    ...(canSwap ? [{
      label: t('logger.swapAction'), detail: active.rx ? t('logger.swapHint') : t('logger.replaceHint'),
      icon: 'swap' as const, onPress: openSwap,
    }] : []),
    ...(active.swappedFrom ? [{
      label: t('logger.swapBack', { exercise: shipped(active.swappedFrom.name) }), icon: 'repeat' as const,
      onPress: () => { void swapTo(active.swappedFrom!.id, active.swappedFrom!.name); },
    }] : []),
    { label: t(active.note ? 'logger.editNote' : 'logger.addNote'), icon: 'note', onPress: () => { stay(); setNoting(true); } },
  ] : [];

  return (
    <>
      <Stack.Screen options={{
        title: clientName,
        headerRight: () => (
          <HeaderSide>
            <Pressable accessibilityRole="button" onPress={() => setConfirmFinish(true)} style={s.finish}>
              <T variant="headline" tone="tint">{t('floor.finish')}</T>
            </Pressable>
          </HeaderSide>
        ),
      }} />
      <Body keyboard contentStyle={{ paddingBottom: rest ? 140 : space.xxl }}>
        {/* The session at a glance */}
        <View style={{ paddingHorizontal: space.lg }}>
          <HStack justify="space-between">
            <VStack gap={0} style={{ flex: 1 }}>
              <T variant="title2">{plan.data ? plan.data.day.name : t('titles.workout')}</T>
              <T variant="subhead" tone="label2">
                {plan.data ? t('floor.planLine', { program: plan.data.program.name, week: plan.data.week }) : t('floor.free')}
              </T>
            </VStack>
            <HStack gap={space.lg}>
              <VStack gap={0} align="center"><T variant="headline">{number(doneSets.length)}</T><T variant="caption2" tone="label2">{t('floor.sets').toUpperCase()}</T></VStack>
              <VStack gap={0} align="center"><T variant="headline">{number(Math.round(toUnits(volume, units)))}</T><T variant="caption2" tone="label2">{t('floor.moved', { unit: unitLabel(units) }).toUpperCase()}</T></VStack>
            </HStack>
          </HStack>
        </View>

        {pr ? <Banner style={{ marginHorizontal: space.lg, marginTop: space.md }} tone="yellow" icon="trophy" title={t('floor.newRecord')} message={pr} /> : null}

        {/* Exercise strip */}
        <View style={{ marginTop: space.lg }}>
          <Strip>
            {slots.map((x) => {
              const on = x.id === active?.id;
              const done = setsDone(x);
              const target = x.rx?.target_sets ?? 0;
              const complete = target > 0 && done >= target;
              return (
                <Pressable key={x.id} accessibilityRole="tab" accessibilityState={{ selected: on }}
                  accessibilityLabel={[
                    x.label, shipped(x.name), target > 0 ? t('floor.setsDone', { done, target }) : null,
                    x.swappedFrom ? t('logger.swappedFrom', { exercise: shipped(x.swappedFrom.name) }) : null,
                    warnings.data?.has(x.exerciseId) ? t('injuries.flagged') : null,
                  ].filter(Boolean).join(t('common.listSeparator'))}
                  onPress={() => { tap('select'); setCurrent(x.id); setPicking(false); }}
                  style={s.chipArea}>
                  <View style={[s.chip, on && s.chipOn]}>
                  {complete ? <Icon name="checkCircle" size={14} color={on ? '#FFF' : c.green} /> : null}
                  {x.swappedFrom ? <Icon name="swap" size={14} color={on ? '#FFF' : c.label2} /> : null}
                  {warnings.data?.has(x.exerciseId) ? <Icon name="bandage" size={14} color={on ? '#FFF' : c.red} /> : null}
                  {x.label ? <T variant="caption" weight="700" style={on ? s.onText : { color: c.ink.purple }}>{x.label}</T> : null}
                  <T variant="subhead" weight="600" style={on ? s.onText : undefined} lines={1}>{shipped(x.name)}</T>
                  {target > 0 ? <T variant="caption" style={on ? s.onTextDim : undefined} tone={on ? undefined : 'label2'}>{done}/{target}</T> : null}
                  </View>
                </Pressable>
              );
            })}
            <Pressable accessibilityRole="button" accessibilityLabel={t('dayEditor.add')} onPress={() => { setSwapping(false); setPicking(!picking); }} style={s.chipArea}>
              <View style={[s.chip, picking && s.chipOn]}>
              <Icon name="plus" size={14} color={picking ? '#FFF' : c.tint} />
              <T variant="subhead" weight="600" style={picking ? s.onText : { color: c.ink.tint }}>{t('floor.exercise')}</T>
              </View>
            </Pressable>
          </Strip>
        </View>

        {picking ? (
          <Section plain>
            <Card padded={false}>
              <View style={{ padding: space.md }}>
                <SearchField value={search} onChangeText={setSearch} placeholder={t('floor.searchHint')} />
              </View>
              {(results.data ?? []).map((e) => (
                <ListRow key={e.id} title={shipped(e.name)} subtitle={[PATTERN_LABEL[e.category] ?? e.category, e.equipment].filter(Boolean).map(shipped).join(' · ')}
                  onPress={() => pick(e.id, e.name)} accessory="none"
                  trailing={pickerWarnings.has(e.id) ? <Tag label={t('injuries.flagged')} hue="red" icon="bandage" /> : undefined} />
              ))}
            </Card>
          </Section>
        ) : null}

        {!active ? (
          <Section plain>
            <Card><EmptyState icon="strength" hue="orange" title={t('floor.pickTitle')} message={t('floor.pickBody')} action={t('dayEditor.add')} onAction={() => setPicking(true)} /></Card>
          </Section>
        ) : swapping ? (
          <Section plain>
            <SwapPicker key={active.id} slot={active} clientId={clientId} exclude={slots.map((x) => x.exerciseId)}
              onPick={(id, name) => { void swapTo(id, name); }} onCancel={() => setSwapping(false)} />
          </Section>
        ) : (
          <Section plain>
            {warnings.data?.get(active.exerciseId) ? (
              <InjuryWarning exercise={shipped(active.name)} hits={warnings.data.get(active.exerciseId)!} style={{ marginBottom: space.md }}
                onSwap={canSwap ? openSwap : undefined} />
            ) : null}
            <Card>
              <HStack justify="space-between" align="flex-start">
                <VStack gap={2} style={{ flex: 1 }}>
                  <T variant="title3" weight="700">{shipped(active.name)}</T>
                  {active.swappedFrom ? (
                    <T variant="footnote" tone="orange" weight="600">{t('logger.swappedFrom', { exercise: shipped(active.swappedFrom.name) })}</T>
                  ) : null}
                  {active.rx ? (
                    <T variant="subhead" tone="label2">
                      {[
                        by(active.rx.target_sets, repRange(active.rx.target_reps_min, active.rx.target_reps_max)),
                        active.rx.target_rpe_tenths ? t('programs.rpe', { value: formatRpe(active.rx.target_rpe_tenths) }) : null,
                        active.rx.rest_seconds ? t('programs.rest', { time: formatRest(active.rx.rest_seconds) }) : null,
                      ].filter(Boolean).join(' · ')}
                    </T>
                  ) : null}
                  {active.rx?.notes ? <T variant="footnote" tone="indigo">{t('floor.quote', { text: active.rx.notes })}</T> : null}
                </VStack>
                <HStack gap={space.sm}>
                  {(last.data ?? []).length > working.length ? <Button label={t('floor.repeat')} icon="repeat" size="small" variant="tinted" onPress={() => { void clone(); }} /> : null}
                  <IconButton icon="more" variant="gray" size={TOUCH} label={t('logger.optionsA11y', { exercise: shipped(active.name) })} onPress={() => setMenu(true)} />
                </HStack>
              </HStack>

              {noting ? (
                <ExerciseNoteEditor key={active.id} initial={active.note} onSave={(text) => { void saveNote(text); }} onCancel={() => setNoting(false)} />
              ) : active.note ? (
                <Pressable accessibilityRole="button" accessibilityLabel={`${t('logger.editNote')}. ${active.note}`}
                  onPress={() => { tap('select'); stay(); setNoting(true); }} style={({ pressed }) => [s.note, pressed && { opacity: 0.6 }]}>
                  <Icon name="note" size={16} color={c.indigo} />
                  <T variant="subhead" style={{ flex: 1 }}>{active.note}</T>
                </Pressable>
              ) : null}

              {lastNote.data ? (
                <T variant="footnote" tone="label2" style={{ marginTop: space.sm }}>
                  {t('logger.lastNote', { date: date(lastNote.data.on, 'short'), note: lastNote.data.notes })}
                </T>
              ) : null}

              {offered ? (
                <Pressable accessibilityRole="button" onPress={() => { void swapTo(offered.id, offered.name); }}
                  style={({ pressed }) => [s.tip, { backgroundColor: wash(c.orange, 0.12) }, pressed && { opacity: 0.6 }]}>
                  <Icon name="swap" size={16} color={c.orange} />
                  <VStack gap={0} style={{ flex: 1 }}>
                    <T variant="subhead" weight="700">{t('logger.lastSwap', { exercise: shipped(offered.name) })}</T>
                    <T variant="footnote" tone="label2">{t('logger.lastSwapAction')}</T>
                  </VStack>
                </Pressable>
              ) : null}

              {(last.data ?? []).length > 0 ? (
                <T variant="footnote" tone="label2" style={{ marginTop: space.sm }}>
                  {t('floor.lastTime', {
                    sets: (last.data ?? []).filter((x) => x.completed === 1)
                      .map((x) => `${formatLoad(x.loadGrams, units)} × ${x.reps ?? '—'}`).join(t('common.listSeparator')),
                  })}
                </T>
              ) : null}

              {tip && tip.direction !== 'first' ? (
                <Pressable accessibilityRole="button" onPress={() => { tap('select'); setLoadValue(toUnits(tip.loadGrams, units)); if (tip.reps) setReps(tip.reps); }}
                  style={({ pressed }) => [s.tip, pressed && { opacity: 0.6 }, { backgroundColor: wash(tip.direction === 'up' ? c.green : c.tint, 0.12) }]}>
                  <Icon name={tip.direction === 'up' ? 'up' : 'target'} size={16} color={tip.direction === 'up' ? c.green : c.tint} />
                  <VStack gap={0} style={{ flex: 1 }}>
                    <T variant="subhead" weight="700">{t('floor.suggested', { set: `${formatLoad(tip.loadGrams, units)}${tip.reps ? ` × ${tip.reps}` : ''}` })}</T>
                    <T variant="footnote" tone="label2">{tip.reason}</T>
                  </VStack>
                </Pressable>
              ) : null}

              {/* Set table */}
              <View style={{ marginTop: space.md }}>
                <HStack gap={0} style={s.tableHead}>
                  <T variant="caption2" tone="label2" weight="700" style={{ width: 36 }}>{t('floor.set').toUpperCase()}</T>
                  <T variant="caption2" tone="label2" weight="700" style={{ flex: 1 }}>{unitLabel(units).toUpperCase()}</T>
                  <T variant="caption2" tone="label2" weight="700" style={{ flex: 1 }}>{t('floor.reps').toUpperCase()}</T>
                  <T variant="caption2" tone="label2" weight="700" style={{ width: 44 }}>RPE</T>
                  <View style={{ width: TOUCH_FLOOR }} />
                </HStack>
                {mine.map((set, i) => (
                  <React.Fragment key={set.id}>
                    {/* Sets done before a swap stay under the exercise they were done with. */}
                    {(mixed && set.exerciseId !== mine[i - 1]?.exerciseId) ? (
                      <T variant="footnote" tone="label2" weight="600" style={s.group}>{shipped(set.exerciseName)}</T>
                    ) : null}
                    <SetRow
                      set={set} units={units} position={set.isWarmup === 1 ? null : working.indexOf(set) + 1}
                      open={editing === set.id} onToggle={() => { void toggle(set); }}
                      onEdit={() => { stay(); setEditing(editing === set.id ? null : set.id); }}
                    />
                    {editing === set.id ? (
                      <SetEditor
                        set={set} units={units} step={step} onCancel={() => setEditing(null)}
                        onSave={(change) => { void saveSet(set, change); }} onDelete={() => { void removeSet(set); }}
                      />
                    ) : null}
                  </React.Fragment>
                ))}
                {mixed && planned > 0 && !mine.some((x) => x.exerciseId === active.exerciseId)
                  ? <T variant="footnote" tone="label2" weight="600" style={s.group}>{shipped(active.name)}</T> : null}
                {Array.from({ length: planned }).map((_, i) => (
                  <View key={`plan-${i}`} style={s.setRow}>
                    {/* The button says all of this; four loose figures would only be in the way of it. */}
                    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={s.plannedFigures}>
                      <T variant="headline" weight="400" tone="label2" style={{ width: 36 }}>{working.length + i + 1}</T>
                      <T variant="headline" weight="400" tone="label2" style={{ flex: 1 }}>{loadValue ? String(loadValue) : '—'}</T>
                      <T variant="headline" weight="400" tone="label2" style={{ flex: 1 }}>{reps}</T>
                      <T variant="subhead" tone="label2" style={{ width: 44 }}>{rpe ?? '—'}</T>
                    </View>
                    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: false }} accessibilityLabel={t('floor.logPlanned', { number: working.length + i + 1, load: formatLoad(fromUnits(loadValue, units), units), reps })}
                      onPress={() => { void logNew(nextIndex + i); }} style={s.tickArea}>
                      <View style={[s.tick, { backgroundColor: c.fill2 }]}><Icon name="check" size={16} color={c.label3} /></View>
                    </Pressable>
                  </View>
                ))}
              </View>

              {removed ? (
                <Banner style={{ marginTop: space.sm }} tone="tint" icon="trash" message={t('logger.setDeleted')}
                  action={t('logger.undo')} onAction={() => { void undoRemove(); }} />
              ) : null}

              <Spacer size={space.lg} />
              <HStack gap={space.md}>
                <Stepper label={t('floor.load')} unit={unitLabel(units)} floor value={loadValue} step={step} onChange={setLoadValue}
                  format={(v) => stepLoad(v, units)} />
                <Stepper label={t('floor.reps')} floor value={reps} step={1} min={0} onChange={setReps} />
              </HStack>
              <Spacer size={space.md} />
              <HStack gap={6}>
                <T variant="footnote" tone="label2" style={{ width: 34 }}>RPE</T>
                {RPES.map((r) => (
                  <Pressable key={r} accessibilityRole="radio" accessibilityState={{ checked: rpe === r }}
                    accessibilityLabel={t('workout.rpeValue', { value: r })}
                    onPress={() => { tap('select'); setRpe(rpe === r ? null : r); }}
                    style={[s.rpe, rpe === r && { backgroundColor: c.solid.tint }]}>
                    <T variant="subhead" weight="600" style={rpe === r ? s.onText : undefined}>{r}</T>
                  </Pressable>
                ))}
              </HStack>
              <Spacer size={space.lg} />
              <Button label={t('floor.logSet', { number: working.length + 1 })} icon="check" variant="filled" full onPress={() => { void logNew(); }} />

              <HStack gap={space.sm} wrap style={{ marginTop: space.md }}>
                <Button label={t('floor.plates')} icon="plates" size="medium" variant="gray" onPress={() => setShowPlates(!showPlates)} />
                {warmups(fromUnits(loadValue, units), units).length > 0 && working.length === 0 ? (
                  <Button label={t('floor.warmups')} icon="flame" size="medium" variant="gray" onPress={() => { void addWarmups(); }} />
                ) : null}
                <Button label={t('floor.rest')} icon="timer" size="medium" variant="gray" onPress={startRest} />
              </HStack>

              {showPlates ? (
                <View style={s.plates}>
                  <T variant="footnote" tone="label2">{t('floor.eachSide', { load: formatLoad(plateLoad.barGrams, units) })}</T>
                  <HStack gap={6} wrap style={{ marginTop: space.sm }}>
                    {plateLoad.perSide.length === 0 ? <T variant="subhead">{t('floor.justBar')}</T> : plateLoad.perSide.map((p, i) => (
                      <View key={i} style={[s.plate, { backgroundColor: plateColour(p, units, c) }]}>
                        <T variant="footnote" weight="700" style={{ color: '#FFF' }}>{p}</T>
                      </View>
                    ))}
                  </HStack>
                  {plateLoad.remainderGrams > 0 ? (
                    <T variant="footnote" tone="orange" style={{ marginTop: 6 }}>{t('floor.remainder', { load: formatLoad(plateLoad.remainderGrams, units) })}</T>
                  ) : null}
                </View>
              ) : null}
            </Card>

            {(() => {
              const i = slots.findIndex((x) => x.id === active.id);
              const nextSlot = slots[i + 1];
              return nextSlot ? (
                <Pressable accessibilityRole="button" onPress={() => { tap(); setCurrent(nextSlot.id); }} style={({ pressed }) => [s.next, pressed && { opacity: 0.6 }]}>
                  <T variant="subhead" tone="label2">{t('floor.next')}</T>
                  <T variant="subhead" weight="600" style={{ flex: 1 }} lines={1}>{shipped(nextSlot.name)}</T>
                  <Icon name="chevronRight" size={14} color={c.label3} weight="bold" />
                </Pressable>
              ) : (
                <View style={{ marginTop: space.lg }}>
                  <Button label={t('floor.finishWorkout')} icon="checkCircle" variant="tinted" hue="green" full onPress={() => setConfirmFinish(true)} />
                </View>
              );
            })()}
          </Section>
        )}
      </Body>

      {rest ? (
        <RestTimer
          endsAt={rest.endsAt}
          total={rest.total}
          onAdjust={(sec) => setRest((r) => (r ? { endsAt: Math.max(Date.now(), r.endsAt + sec * 1000), total: Math.max(1, r.total + sec) } : r))}
          onSkip={() => setRest(null)}
        />
      ) : null}

      <ActionSheet visible={menu} title={active ? shipped(active.name) : undefined} onClose={() => setMenu(false)} actions={menuActions} />

      <ActionSheet
        visible={confirmFinish}
        title={t('floor.finishTitle')}
        message={t('floor.finishBody', { count: doneSets.length })}
        onClose={() => setConfirmFinish(false)}
        actions={[
          { label: t('floor.finishWorkout'), icon: 'checkCircle', hue: 'green', onPress: () => { void finish(); } },
          { label: t('floor.leaveOpen'), icon: 'clock', onPress: () => router.back() },
        ]}
      />
    </>
  );
}

/** A horizontal scroller, without the scroll indicator, padded to the page. */
function Strip({ children }: { children: React.ReactNode }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm, paddingHorizontal: space.lg }}>
      {children}
    </ScrollView>
  );
}

/** Competition plate colours, so the readout matches the rack. */
function plateColour(p: number, units: 'kg' | 'lb', c: Palette): string {
  if (units === 'kg') {
    if (p >= 25) return c.solid.red;
    if (p >= 20) return c.solid.tint;
    if (p >= 15) return c.solid.yellow;
    if (p >= 10) return c.solid.green;
    return c.solid.gray;
  }
  if (p >= 45) return c.solid.tint;
  if (p >= 35) return c.solid.yellow;
  if (p >= 25) return c.solid.green;
  return c.solid.gray;
}

const useStyles = makeStyles((c) => ({
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 38, paddingHorizontal: 14,
    borderRadius: radius.pill, backgroundColor: c.surface, maxWidth: 260,
  },
  // The capsule keeps its size; the thumb gets the height of the strip.
  chipArea: { minHeight: TOUCH_FLOOR, justifyContent: 'center' },
  chipOn: { backgroundColor: c.solid.tint },
  finish: { minHeight: TOUCH, minWidth: TOUCH, justifyContent: 'center', alignItems: 'center' },
  onText: { color: '#FFFFFF' },
  onTextDim: { color: '#FFFFFF' },
  tip: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderRadius: radius.md, marginTop: space.md },
  tableHead: { paddingStart: space.sm, paddingBottom: 6 },
  plannedFigures: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  group: { paddingHorizontal: space.sm, paddingTop: space.sm, paddingBottom: 4 },
  note: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: TOUCH, padding: space.md, marginTop: space.md,
    borderRadius: radius.md, backgroundColor: c.surface2,
  },
  setRow: {
    flexDirection: 'row', alignItems: 'center', paddingStart: space.sm, minHeight: TOUCH_FLOOR, borderRadius: radius.sm,
  },
  tickArea: { width: TOUCH_FLOOR, minHeight: TOUCH_FLOOR, alignItems: 'center', justifyContent: 'center' },
  tick: { width: 40, height: 36, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  rpe: { flex: 1, minHeight: TOUCH_FLOOR, borderRadius: radius.pill, backgroundColor: c.fill2, alignItems: 'center', justifyContent: 'center' },
  plates: { marginTop: space.md, padding: space.md, borderRadius: radius.md, backgroundColor: c.surface2 },
  plate: { minWidth: 40, minHeight: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  next: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.md, minHeight: TOUCH_FLOOR,
    padding: space.lg, borderRadius: radius.lg, backgroundColor: c.surface,
  },
}));
