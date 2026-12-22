/**
 * A training day: the exercises and what is prescribed for each.
 *
 * Prescriptions are edited in place — sets, rep range, load, RPE, rest — on
 * one compact card per exercise, because a trainer writing a programme is
 * tweaking numbers across a whole day and a screen per exercise would bury
 * them. Exercises sharing a superset letter are done back to back, and are
 * labelled A1, A2 as on any written programme.
 */

import React, { useState } from 'react';
import { TextInput, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { findDay, type Prescription, type ProgramDay } from '@/features/programs';
import { useProgram } from '@/features/use-program';
import { useT } from '@/i18n';
import { shipped } from '@/i18n/library';
import { useApp } from '@/state/app';
import { useAttempt } from '@/state/notice';
import { Body, Button, Card, emptyDirection, EmptyState, HStack, IconButton, Section, Spacer, T, Tag, VStack } from '@/ui/components';
import { ActionSheet } from '@/ui/sheet';
import { latinDigits, load as formatLoad, normaliseNumber, parseLoad, unitLabel } from '@/ui/format';
import { HeaderSide } from '@/ui/header';
import { type as typography, inputStart, makeStyles, MAX_TEXT_SCALE, radius, space, TOUCH, useTheme } from '@/ui/theme';

export default function DayScreen() {
  const { program, day: dayId } = useLocalSearchParams<{ program: string; day: string }>();
  const router = useRouter();
  const { prefs } = useApp();
  const { c } = useTheme();
  const { t } = useT();
  const { doc, loading, update, flush } = useProgram(program);
  const attempt = useAttempt();
  const [menuFor, setMenuFor] = useState<Prescription | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const day = doc ? findDay(doc, dayId) : null;
  if (!doc || !day) return <Body><EmptyState icon="strength" title={loading ? t('common.loading') : t('dayEditor.notFound')} /></Body>;

  const setDay = (change: (d: ProgramDay) => ProgramDay) =>
    update((p) => ({ ...p, blocks: p.blocks.map((b) => ({ ...b, days: b.days.map((d) => (d.id === dayId ? change(d) : d)) })) }));
  const setRx = (id: string, patch: Partial<Prescription>) =>
    setDay((d) => ({ ...d, prescriptions: d.prescriptions.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));

  const move = (id: string, by: -1 | 1) => setDay((d) => {
    const list = [...d.prescriptions];
    const i = list.findIndex((p) => p.id === id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= list.length) return d;
    [list[i], list[j]] = [list[j]!, list[i]!];
    return { ...d, prescriptions: list };
  });

  /** Joins an exercise to the next one's superset, or starts a new letter for the pair. */
  const supersetWithNext = (id: string) => setDay((d) => {
    const list = d.prescriptions;
    const i = list.findIndex((p) => p.id === id);
    const next = list[i + 1];
    if (!next) return d;
    const used = new Set(list.map((p) => p.superset_group).filter(Boolean));
    const letter = list[i]!.superset_group || next.superset_group
      || 'ABCDEFGH'.split('').find((l) => !used.has(l)) || 'A';
    return { ...d, prescriptions: list.map((p, k) => (k === i || k === i + 1 ? { ...p, superset_group: letter } : p)) };
  });

  const remove = () => {
    if (!menuFor) return;
    const id = menuFor.id;
    setDay((d) => ({ ...d, prescriptions: d.prescriptions.filter((p) => p.id !== id) }));
  };

  const deleteDay = () => {
    update((p) => ({ ...p, blocks: p.blocks.map((b) => ({ ...b, days: b.days.filter((d) => d.id !== dayId) })) }));
    setTimeout(() => { void attempt(async () => { await flush(); router.back(); }); }, 0);
  };

  const labels = supersetLabels(day.prescriptions);

  return (
    <>
      <Stack.Screen options={{
        title: day.name,
        headerRight: () => <HeaderSide><IconButton icon="trash" label={t('dayEditor.delete')} size={34} variant="gray" onPress={() => setConfirmDelete(true)} /></HeaderSide>,
      }} />
      <Body keyboard>
        <View style={{ paddingHorizontal: space.xl }}>
          <TextInput
            maxFontSizeMultiplier={MAX_TEXT_SCALE}
            accessibilityLabel={t('dayEditor.name')}
            value={day.name}
            onChangeText={(name) => setDay((d) => ({ ...d, name }))}
            style={[typography.title1, { textAlign: inputStart }, { color: c.label, minHeight: TOUCH, padding: 0 }]}
          />
          <T variant="subhead" tone="label2" style={{ marginTop: 4 }}>{doc.name}</T>
        </View>

        <Section plain title={t('dayEditor.exercises')}>
          {day.prescriptions.length === 0 ? (
            <Card><EmptyState icon="strength" hue="orange" title={t('programs.noExercises')} message={t('dayEditor.emptyBody')} /></Card>
          ) : (
            <VStack gap={space.md}>
              {day.prescriptions.map((p) => (
                <RxCard key={p.id} rx={p} label={labels.get(p.id)} units={prefs.units}
                  onChange={(patch) => setRx(p.id, patch)} onMenu={() => setMenuFor(p)} />
              ))}
            </VStack>
          )}
        </Section>

        <View style={{ paddingHorizontal: space.lg, marginTop: space.lg }}>
          <Button
            label={t('dayEditor.add')} icon="plus" variant="tinted" full
            onPress={() => { void attempt(async () => { await flush(); router.push({ pathname: '/exercises', params: { program, day: dayId } }); }); }}
          />
        </View>
        <T variant="footnote" tone="label2" align="center" style={{ marginTop: space.md, paddingHorizontal: space.xl }}>
          {t('dayEditor.loadHint')}
        </T>
        <Spacer />
      </Body>

      <ActionSheet
        visible={!!menuFor}
        title={menuFor ? shipped(menuFor.exercise_name ?? '') : undefined}
        onClose={() => setMenuFor(null)}
        actions={menuFor ? [
          { label: t('dayEditor.moveUp'), icon: 'chevronUp', onPress: () => move(menuFor.id, -1) },
          { label: t('dayEditor.moveDown'), icon: 'chevronDown', onPress: () => move(menuFor.id, 1) },
          menuFor.superset_group
            ? { label: t('dayEditor.unsuperset'), icon: 'layers', onPress: () => setRx(menuFor.id, { superset_group: '' }) }
            : { label: t('dayEditor.superset'), icon: 'layers', onPress: () => supersetWithNext(menuFor.id) },
          { label: t('dayEditor.removeExercise'), icon: 'trash', destructive: true, onPress: remove },
        ] : []}
      />
      <ActionSheet
        visible={confirmDelete}
        title={t('dayEditor.deleteTitle', { name: day.name })}
        message={t('dayEditor.deleteBody')}
        onClose={() => setConfirmDelete(false)}
        actions={[{ label: t('dayEditor.deleteAction'), destructive: true, onPress: deleteDay }]}
      />
    </>
  );
}

/** "A1", "A2" for exercises sharing a superset letter, in order. */
function supersetLabels(list: Prescription[]): Map<string, string> {
  const seen = new Map<string, number>();
  const out = new Map<string, string>();
  for (const p of list) {
    if (!p.superset_group) continue;
    const n = (seen.get(p.superset_group) ?? 0) + 1;
    seen.set(p.superset_group, n);
    out.set(p.id, `${p.superset_group}${n}`);
  }
  return out;
}

function RxCard({
  rx, label, units, onChange, onMenu,
}: {
  rx: Prescription;
  label?: string;
  units: 'kg' | 'lb';
  onChange: (patch: Partial<Prescription>) => void;
  onMenu: () => void;
}) {
  const s = useStyles();
  const { t } = useT();
  return (
    <Card>
      <HStack gap={space.sm}>
        {label ? <Tag label={label} hue="purple" solid /> : null}
        <T variant="headline" lines={1} style={{ flex: 1 }}>{shipped(rx.exercise_name ?? '') || t('floor.exercise')}</T>
        <IconButton icon="more" label={`${t('dayEditor.options')}: ${shipped(rx.exercise_name ?? '')}`} variant="gray" size={30} onPress={onMenu} />
      </HStack>
      <View style={s.grid}>
        <Mini label={t('dayEditor.sets')} value={String(rx.target_sets)} onChange={(text) => {
          const n = parseInt(latinDigits(text), 10); if (Number.isFinite(n) && n > 0) onChange({ target_sets: Math.min(50, n) });
        }} />
        <Mini label={t('dayEditor.reps')} value={rx.target_reps_min == null ? '' : rx.target_reps_max != null && rx.target_reps_max !== rx.target_reps_min ? `${rx.target_reps_min}-${rx.target_reps_max}` : String(rx.target_reps_min)}
          keyboard="numbers-and-punctuation" placeholder="8-10"
          onChange={(text) => {
            const m = latinDigits(text).match(/^\s*(\d+)\s*(?:[-–]\s*(\d+))?\s*$/);
            if (!text.trim()) onChange({ target_reps_min: null, target_reps_max: null });
            else if (m) {
              const lo = Number(m[1]); const hi = m[2] ? Number(m[2]) : lo;
              onChange({ target_reps_min: Math.min(lo, hi), target_reps_max: Math.max(lo, hi) });
            }
          }} />
        <Mini label={unitLabel(units)} value={rx.target_load_grams == null ? '' : formatLoad(rx.target_load_grams, units).replace(/\s.*$/, '')} placeholder={t('dayEditor.auto')}
          onChange={(text) => onChange({ target_load_grams: parseLoad(text, units) })} />
        <Mini label="RPE" value={rx.target_rpe_tenths == null ? '' : String(rx.target_rpe_tenths / 10)} placeholder="—"
          onChange={(text) => {
            const v = Number(normaliseNumber(text));
            onChange({ target_rpe_tenths: text.trim() && Number.isFinite(v) && v >= 0 && v <= 10 ? Math.round(v * 10) : null });
          }} />
        <Mini label={t('dayEditor.restSeconds')} value={rx.rest_seconds == null ? '' : String(rx.rest_seconds)} placeholder="90"
          onChange={(text) => { const n = parseInt(latinDigits(text), 10); onChange({ rest_seconds: Number.isFinite(n) ? n : null }); }} />
      </View>
      <NoteField value={rx.notes} onChange={(notes) => onChange({ notes })} />
    </Card>
  );
}

/**
 * A small numeric cell.
 *
 * Holds its own text while focused, so typing "7." or "8-" is not reformatted
 * out from under the thumb; the parsed value goes up on every keystroke.
 */
function Mini({
  label, value, onChange, placeholder, keyboard = 'decimal-pad',
}: {
  label: string; value: string; onChange: (t: string) => void; placeholder?: string;
  keyboard?: 'decimal-pad' | 'numbers-and-punctuation';
}) {
  const { c } = useTheme();
  const s = useStyles();
  const [text, setText] = useState<string | null>(null);
  return (
    <View style={s.mini}>
      <T variant="caption2" tone="label2" weight="600" align="center">{label.toUpperCase()}</T>
      <TextInput
        maxFontSizeMultiplier={MAX_TEXT_SCALE}
        accessibilityLabel={label}
        value={text ?? value}
        onFocus={() => setText(value)}
        onBlur={() => setText(null)}
        onChangeText={(t) => { setText(t); onChange(t); }}
        placeholder={placeholder}
        placeholderTextColor={c.label2}
        keyboardType={keyboard}
        selectTextOnFocus
        style={[typography.headline, s.miniInput, { color: c.label }]}
      />
    </View>
  );
}

function NoteField({ value, onChange }: { value: string; onChange: (t: string) => void }) {
  const { c } = useTheme();
  const { t } = useT();
  return (
    <TextInput
      maxFontSizeMultiplier={MAX_TEXT_SCALE}
      accessibilityLabel={t('dayEditor.note')}
      value={value}
      onChangeText={onChange}
      placeholder={t('dayEditor.notePlaceholder')}
      {...emptyDirection(value)}
      placeholderTextColor={c.label2}
      style={[typography.subhead, { textAlign: inputStart }, { color: c.label2, marginTop: space.sm, minHeight: TOUCH, padding: 0 }]}
    />
  );
}

const useStyles = makeStyles((c) => ({
  grid: { flexDirection: 'row', gap: 6, marginTop: space.md },
  mini: { flex: 1, backgroundColor: c.surface2, borderRadius: radius.sm, paddingTop: 6, paddingBottom: 2 },
  miniInput: { textAlign: 'center', minHeight: TOUCH, minWidth: 0, padding: 0, fontVariant: ['tabular-nums'] },
}));
