/**
 * The pieces of the floor logger that correct and annotate a workout: a set
 * row that opens into an editor, the swap picker and the exercise note.
 *
 * Everything is edited in place. A sheet over the set table would hide the
 * sets the trainer is comparing against, and every control here is 56 points
 * tall because it is hit mid-set with one hand.
 */

import React, { useState } from 'react';
import { Pressable, View } from 'react-native';

import { alternatives, MAX_LOG_NOTE, type Slot } from '@/features/logger';
import { PATTERN_LABEL } from '@/features/library';
import type { SetInput } from '@/features/actions';
import type { LoggedSet } from '@/features/queries';
import { fromUnits, toUnits } from '@/features/training';
import { useT } from '@/i18n';
import { shipped } from '@/i18n/library';
import { useQuery } from '@/state/app';
import {
  Button, Card, EmptyState, Field, HStack, ListRow, SearchField, Spacer, Stepper, T, Tag, tap, VStack,
} from './components';
import { load as formatLoad, rpe as formatRpe, unitLabel } from './format';
import { Icon } from './icon';
import { makeStyles, radius, space, TOUCH_FLOOR, useTheme, wash } from './theme';

const RPES = [6, 7, 8, 9, 10];

/** A load as the logger shows it: no trailing zeros. */
export function stepLoad(value: number, units: 'kg' | 'lb'): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(units === 'kg' ? 2 : 1).replace(/0$/, '');
}

/** One set: tap the row to edit it, tap the tick to say it was performed. */
export function SetRow({ set, position, units, open, onEdit, onToggle }: {
  set: LoggedSet;
  /** Its number among the working sets; null for a warm-up. */
  position: number | null;
  units: 'kg' | 'lb';
  open: boolean;
  onEdit: () => void;
  onToggle: () => void;
}) {
  const { t } = useT();
  const { c } = useTheme();
  const s = useStyles();
  const done = set.completed === 1;
  const name = position === null ? t('logger.warmUpSet') : t('logger.setNumber', { number: position });
  const annotation = [set.tempo ? t('logger.tempoValue', { tempo: set.tempo }) : null, set.notes || null].filter(Boolean).join(' · ');
  return (
    <View style={[s.setRow, done && { backgroundColor: wash(c.green, 0.1) }, open && { backgroundColor: c.fill2 }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={[
          t('logger.setA11y', { set: name, load: formatLoad(set.loadGrams, units), count: set.reps ?? 0 }),
          set.rpeTenths ? t('workout.rpeValue', { value: formatRpe(set.rpeTenths) }) : null,
          t(done ? 'logger.setIsDone' : 'logger.setNotDone'), annotation || null,
        ].filter(Boolean).join(t('common.listSeparator'))}
        accessibilityHint={t('logger.editSetHint')}
        onPress={() => { tap('select'); onEdit(); }}
        style={({ pressed }) => [s.setTap, pressed && { opacity: 0.6 }]}
      >
        <HStack gap={0}>
          <View style={{ width: 36 }}>
            {position === null ? <View style={{ alignSelf: 'flex-start' }}><Tag label="W" hue="orange" /></View> : <T variant="headline" tone="label2">{position}</T>}
          </View>
          <T variant="headline" style={{ flex: 1 }} weight={done ? '600' : '400'} tone={done ? 'label' : 'label2'}>{formatLoad(set.loadGrams, units).replace(/\s.*$/, '')}</T>
          <T variant="headline" style={{ flex: 1 }} weight={done ? '600' : '400'} tone={done ? 'label' : 'label2'}>{set.reps ?? '—'}</T>
          <T variant="subhead" style={{ width: 44 }} tone="label2">{set.rpeTenths ? formatRpe(set.rpeTenths) : '—'}</T>
        </HStack>
        {annotation ? <T variant="footnote" tone="label2" lines={2} style={{ marginStart: 36 }}>{annotation}</T> : null}
      </Pressable>
      <Pressable
        accessibilityRole="checkbox" accessibilityState={{ checked: done }}
        accessibilityLabel={t('logger.setDoneA11y', { set: name })}
        onPress={onToggle} style={s.tickArea}
      >
        <View style={[s.tick, { backgroundColor: done ? c.solid.green : c.fill2 }]}>
          <Icon name="check" size={16} color={done ? '#FFF' : c.label3} />
        </View>
      </Pressable>
    </View>
  );
}

/**
 * The editor under a set.
 *
 * Only what was touched is written: a load of 82.5 kg read in pounds and
 * saved untouched must not come back as 82.55.
 */
export function SetEditor({ set, units, step, onSave, onDelete, onCancel }: {
  set: LoggedSet;
  units: 'kg' | 'lb';
  step: number;
  onSave: (change: SetInput) => void;
  onDelete: () => void;
  onCancel: () => void;
}) {
  const { t } = useT();
  const { c } = useTheme();
  const s = useStyles();
  const [load, setLoad] = useState<number | null>(null);
  const [reps, setReps] = useState<number | null>(null);
  const [rpe, setRpe] = useState(set.rpeTenths == null ? null : set.rpeTenths / 10);
  const [warmup, setWarmup] = useState(set.isWarmup === 1);
  const [tempo, setTempo] = useState(set.tempo);
  const [notes, setNotes] = useState(set.notes);
  const tooLong = notes.trim().length > MAX_LOG_NOTE;

  const save = () => {
    const change: SetInput = { isWarmup: warmup, tempo: tempo.trim(), notes: notes.trim() };
    if (load !== null) change.loadGrams = fromUnits(load, units);
    if (reps !== null) change.reps = reps;
    const tenths = rpe === null ? null : Math.round(rpe * 10);
    if (tenths !== set.rpeTenths) change.rpeTenths = tenths;
    onSave(change);
  };

  return (
    <View style={s.editor}>
      <HStack gap={space.sm}>
        <Stepper label={t('logger.load')} unit={unitLabel(units)} floor value={load ?? toUnits(set.loadGrams ?? 0, units)} step={step}
          onChange={setLoad} format={(v) => stepLoad(v, units)} />
        <Stepper label={t('workout.reps')} floor value={reps ?? set.reps ?? 0} step={1} min={0} onChange={setReps} />
      </HStack>
      <HStack gap={6}>
        <T variant="footnote" tone="label2" style={{ width: 34 }}>{t('workout.rpe')}</T>
        {RPES.map((r) => (
          <Pressable key={r} accessibilityRole="radio" accessibilityState={{ checked: rpe === r }}
            accessibilityLabel={t('workout.rpeValue', { value: r })}
            onPress={() => { tap('select'); setRpe(rpe === r ? null : r); }}
            style={[s.chip, { flex: 1 }, rpe === r && { backgroundColor: c.solid.tint }]}>
            <T variant="subhead" weight="600" style={rpe === r ? { color: '#FFF' } : undefined}>{r}</T>
          </Pressable>
        ))}
      </HStack>
      <HStack gap={space.sm} align="flex-end">
        <Field label={t('logger.tempo')} placeholder="3-1-1" value={tempo} onChangeText={setTempo} onCard autoCapitalize="none" style={{ flex: 1 }} />
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: warmup }} accessibilityLabel={t('logger.warmUpSet')}
          onPress={() => { tap('select'); setWarmup(!warmup); }}
          style={[s.chip, { paddingHorizontal: space.lg }, warmup && { backgroundColor: c.solid.orange }]}>
          <T variant="subhead" weight="600" style={warmup ? { color: '#FFF' } : undefined}>{t('logger.warmUpSet')}</T>
        </Pressable>
      </HStack>
      <Field label={t('logger.setNote')} placeholder={t('logger.setNotePlaceholder')} value={notes} onChangeText={setNotes}
        multiline onCard hint={tooLong ? t('logger.noteTooLong') : undefined} />
      <Button label={t('logger.saveSet')} icon="check" variant="filled" full disabled={tooLong} onPress={save} />
      <HStack gap={space.sm}>
        <Button label={t('logger.deleteSet')} icon="trash" variant="destructive" full style={{ flex: 1 }} onPress={onDelete} />
        <Button label={t('common.cancel')} variant="gray" full style={{ flex: 1 }} onPress={onCancel} />
      </HStack>
    </View>
  );
}

/** The note on an exercise, being written. */
export function ExerciseNoteEditor({ initial, onSave, onCancel }: {
  initial: string; onSave: (notes: string) => void; onCancel: () => void;
}) {
  const { t } = useT();
  const [notes, setNotes] = useState(initial);
  const tooLong = notes.trim().length > MAX_LOG_NOTE;
  return (
    <VStack gap={space.md} style={{ marginTop: space.md }}>
      <Field label={t('logger.exerciseNote')} placeholder={t('logger.exerciseNotePlaceholder')} value={notes}
        onChangeText={setNotes} multiline onCard autoFocus hint={tooLong ? t('logger.noteTooLong') : undefined} />
      <HStack gap={space.sm}>
        <Button label={t('common.save')} icon="check" variant="filled" full style={{ flex: 1 }} disabled={tooLong} onPress={() => onSave(notes)} />
        <Button label={t('common.cancel')} variant="gray" full style={{ flex: 1 }} onPress={onCancel} />
      </HStack>
    </VStack>
  );
}

/**
 * Chooses what to do instead. Opens on the same movement; searching looks
 * through the whole library. Exercises an injury rules out are marked and come
 * last, never hidden: the trainer decides.
 */
export function SwapPicker({ slot, clientId, exclude, onPick, onCancel }: {
  slot: Slot;
  clientId: string;
  exclude: string[];
  onPick: (id: string, name: string) => void;
  onCancel: () => void;
}) {
  const { t } = useT();
  const [search, setSearch] = useState('');
  const original = slot.swappedFrom ?? { id: slot.exerciseId, name: slot.name };
  const excluded = exclude.join(',');
  const options = useQuery(
    (d) => alternatives(d, { clientId, exerciseId: original.id, exclude: excluded ? excluded.split(',') : [], search }),
    [clientId, original.id, excluded, search],
  );
  const list = options.data ?? [];
  return (
    <Card padded={false}>
      <HStack justify="space-between" style={{ paddingHorizontal: space.lg, paddingTop: space.md }}>
        <VStack gap={0} style={{ flex: 1 }}>
          <T variant="headline">{t('logger.swapTitle', { exercise: shipped(slot.name) })}</T>
          <T variant="footnote" tone="label2">{slot.rx ? t('logger.swapHint') : t('logger.replaceHint')}</T>
        </VStack>
        <Button label={t('common.cancel')} size="medium" variant="plain" onPress={onCancel} />
      </HStack>
      <View style={{ padding: space.md }}>
        <SearchField value={search} onChangeText={setSearch} placeholder={t('logger.swapSearch')} />
      </View>
      {list.map((e) => (
        <ListRow
          key={e.id} title={shipped(e.name)} accessory="none"
          subtitle={[shipped(PATTERN_LABEL[e.category] ?? ''), shipped(e.equipment), e.timesDone > 0 ? t('logger.doneBefore', { count: e.timesDone }) : null].filter(Boolean).join(' · ')}
          trailing={e.warnings.length ? <Tag label={t('injuries.flagged')} hue="red" icon="bandage" /> : undefined}
          onPress={() => onPick(e.id, e.name)}
        />
      ))}
      {!options.loading && list.length === 0 ? (
        <EmptyState
          icon="search" title={t(search.trim() ? 'logger.noMatchTitle' : 'logger.noAlternativesTitle')}
          message={t(search.trim() ? 'logger.noMatchBody' : 'logger.noAlternativesBody')}
        />
      ) : null}
      <Spacer size={space.sm} />
    </Card>
  );
}

const useStyles = makeStyles((c) => ({
  setRow: { flexDirection: 'row', alignItems: 'center', paddingStart: space.sm, minHeight: TOUCH_FLOOR, borderRadius: radius.sm, marginBottom: 2 },
  setTap: { flex: 1, minHeight: TOUCH_FLOOR, justifyContent: 'center', paddingVertical: 6 },
  tickArea: { width: TOUCH_FLOOR, minHeight: TOUCH_FLOOR, alignItems: 'center', justifyContent: 'center' },
  tick: { width: 40, height: 36, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  editor: { gap: space.md, paddingHorizontal: space.sm, paddingVertical: space.md, marginBottom: space.sm, borderRadius: radius.md, borderWidth: 1, borderColor: c.separator },
  chip: { minHeight: TOUCH_FLOOR, borderRadius: radius.pill, backgroundColor: c.fill2, alignItems: 'center', justifyContent: 'center' },
}));
