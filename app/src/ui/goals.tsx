/**
 * The pieces every goal screen shares: the picker of kinds, the form for the
 * numbers, and the card that shows how far along a client is.
 *
 * Shared because a goal is set from three places — the client's profile, the
 * new-client form and the set-up wizard — and a goal set from any of them
 * should look and behave the same.
 */

import React from 'react';
import { Pressable, View } from 'react-native';

import {
  GOAL_KINDS, formatValue, goalTitle, isManual, kindInfo, liftOptions, parseValue, siteLabel, SITES, suggestTitle,
  type GoalForm, type GoalKind, type GoalMetric, type GoalWithProgress, type Pace, type Units,
} from '@/features/goals';
import { bodyReadings, sitesOf } from '@/features/measurements';
import { useT, type TKey } from '@/i18n';
import { shipped } from '@/i18n/library';
import { addLocalDays, localDay, parseDay } from '@/lib/day';
import { useQuery } from '@/state/app';
import { distance as formatDistance, parseNumber, unitLabel } from '@/ui/format';
import {
  ChipBar, FieldRow, HStack, IconBubble, IconTile, ProgressBar, Section, T, Tag, tap, toneColor, VStack,
} from './components';
import { radius, space, useTheme, wash, type Hue } from './theme';

/* ───────────────────────────── kinds ───────────────────────────── */

/**
 * Big cards, two to a row: the first question of a goal is what the client
 * wants in their own words, and these are the words.
 */
export function KindGrid({ value, onChange, kinds }: {
  value: GoalKind | null;
  onChange: (kind: GoalKind) => void;
  /** A shorter list where space is tight (the set-up wizard). */
  kinds?: GoalKind[];
}) {
  const { t } = useT();
  const { c } = useTheme();
  const shown = kinds ? GOAL_KINDS.filter((k) => kinds.includes(k.kind)) : GOAL_KINDS;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.md, marginHorizontal: space.lg }}>
      {shown.map((k) => {
        const on = k.kind === value;
        const color = toneColor(c, k.hue);
        return (
          <Pressable
            key={k.kind}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            accessibilityLabel={`${t(`goals.kinds.${k.kind}.title` as TKey)}. ${t(`goals.kinds.${k.kind}.blurb` as TKey)}`}
            onPress={() => { tap('select'); onChange(k.kind); }}
            style={({ pressed }) => [{
              flexBasis: '47%', flexGrow: 1, minHeight: 112, padding: space.md, gap: space.sm,
              borderRadius: radius.lg, backgroundColor: on ? wash(color, c.scheme === 'dark' ? 0.24 : 0.14) : c.surface,
              borderWidth: 2, borderColor: on ? color : 'transparent',
            }, pressed && { opacity: 0.8, transform: [{ scale: 0.98 }] }]}
          >
            <IconTile icon={k.icon} hue={k.hue} size={44} />
            <VStack gap={2}>
              <T variant="headline" lines={2}>{t(`goals.kinds.${k.kind}.title` as TKey)}</T>
              <T variant="footnote" tone="label2" lines={2}>{t(`goals.kinds.${k.kind}.blurb` as TKey)}</T>
            </VStack>
          </Pressable>
        );
      })}
    </View>
  );
}

/* ───────────────────────────── the form ───────────────────────────── */

function unitSuffix(metric: GoalMetric, units: Units, customUnit: string): string | undefined {
  switch (metric) {
    case 'body_weight':
    case 'lift_1rm': return unitLabel(units);
    case 'body_fat': return '%';
    case 'circumference': return unitLabel('cm');
    case 'distance_time': return 'mm:ss';
    case 'custom': return customUnit.trim() || undefined;
    default: return undefined;
  }
}

function placeholder(metric: GoalMetric, units: Units): string {
  switch (metric) {
    case 'body_weight': return units === 'kg' ? '80' : '176';
    case 'lift_1rm': return units === 'kg' ? '100' : '225';
    case 'body_fat': return '18';
    case 'circumference': return '80';
    case 'distance_time': return '28:30';
    case 'sessions_per_week': return '3';
    default: return '10';
  }
}

/** Deadlines a trainer actually sets, counted from the goal's start. */
const HORIZONS: { key: string; weeks?: number; months?: number }[] = [
  { key: 'w4', weeks: 4 }, { key: 'w8', weeks: 8 }, { key: 'w12', weeks: 12 },
  { key: 'm6', months: 6 }, { key: 'm12', months: 12 },
];

function horizonDate(startsOn: string, h: { weeks?: number; months?: number }): string {
  const start = parseDay(startsOn);
  if (h.weeks) return localDay(addLocalDays(start, h.weeks * 7));
  return localDay(new Date(start.getFullYear(), start.getMonth() + (h.months ?? 0), start.getDate()));
}

/**
 * The numbers of a goal, laid out for its measure: a lift picks its lift, a
 * waist goal its site, a run its distance. The title writes itself from the
 * numbers until the trainer types their own.
 */
export function GoalFields({ form, onChange, units, clientId }: {
  form: GoalForm;
  onChange: (form: GoalForm) => void;
  units: Units;
  clientId: string | null;
}) {
  const { t, date } = useT();
  const info = kindInfo(form.kind);
  const set = (patch: Partial<GoalForm>) => onChange({ ...form, ...patch });
  const lifts = useQuery((d) => liftOptions(d, clientId), [clientId]);
  // The client's own places too: whatever is measured can be a target.
  const measured = useQuery((d) => (clientId ? bodyReadings(d, clientId) : Promise.resolve([])), [clientId]);
  const sites: string[] = sitesOf(measured.data ?? []);
  if (form.site && !sites.includes(form.site)) sites.push(form.site);
  const suffix = unitSuffix(form.metric, units, form.customUnit);
  const keyboard = form.metric === 'distance_time' ? 'numbers-and-punctuation' : 'decimal-pad';

  const suggested = form.titleTouched ? '' : suggestTitleFor(form, units, t);

  const horizons = HORIZONS.map((h) => ({
    value: horizonDate(form.startsOn, h),
    label: h.weeks ? t('goals.dates.weeks', { count: h.weeks }) : t('goals.dates.months', { count: h.months ?? 0 }),
  }));
  const dateOptions = [
    ...horizons,
    ...(form.targetDate && !horizons.some((h) => h.value === form.targetDate) ? [{ value: form.targetDate, label: date(form.targetDate, 'short') }] : []),
    { value: 'none', label: t('goals.dates.none') },
  ];

  return (
    <>
      {info.metrics.length > 1 ? (
        <View style={{ marginTop: space.xl }}>
          <T variant="footnote" tone="label2" weight="600" style={{ marginHorizontal: space.xl, marginBottom: space.sm }}>
            {t('goals.fields.measure').toUpperCase()}
          </T>
          <ChipBar
            options={info.metrics.map((m) => ({ value: m, label: t(`goals.metrics.${m}` as TKey) }))}
            value={form.metric}
            onChange={(metric) => set({ metric, startText: '', targetText: '', latestText: '' })}
          />
        </View>
      ) : null}

      {form.metric === 'lift_1rm' ? (
        <View style={{ marginTop: space.lg }}>
          <T variant="footnote" tone="label2" weight="600" style={{ marginHorizontal: space.xl, marginBottom: space.sm }}>
            {t('goals.fields.lift').toUpperCase()}
          </T>
          {(lifts.data ?? []).length === 0 ? (
            <T variant="subhead" tone="label2" style={{ marginHorizontal: space.xl }}>{t('goals.hints.noLifts')}</T>
          ) : (
            <ChipBar
              options={(lifts.data ?? []).map((l) => ({ value: l.id, label: shipped(l.name) }))}
              value={form.exerciseId ?? ''}
              onChange={(id) => set({ exerciseId: id, exerciseName: (lifts.data ?? []).find((l) => l.id === id)?.name ?? null })}
            />
          )}
        </View>
      ) : null}

      {form.metric === 'circumference' ? (
        <View style={{ marginTop: space.lg }}>
          <T variant="footnote" tone="label2" weight="600" style={{ marginHorizontal: space.xl, marginBottom: space.sm }}>
            {t('goals.fields.site').toUpperCase()}
          </T>
          <ChipBar
            options={sites.map((s) => ({ value: s, label: siteLabel(s, t) }))}
            value={form.site}
            onChange={(site) => set({ site })}
          />
        </View>
      ) : null}

      <Section footer={fieldHint(form.metric, t)}>
        {form.metric === 'distance_time' ? (
          <FieldRow first label={t('goals.fields.distance')} value={form.distanceText} onChangeText={(distanceText) => set({ distanceText })}
            keyboardType="decimal-pad" placeholder="5" suffix={unitLabel('km')} />
        ) : null}
        {form.metric === 'custom' ? (
          <FieldRow first label={t('goals.fields.unit')} value={form.customUnit} onChangeText={(customUnit) => set({ customUnit })}
            placeholder={t('goals.fields.unitPlaceholder')} autoCapitalize="none" />
        ) : null}
        {form.metric !== 'sessions_per_week' ? (
          <FieldRow
            first={form.metric !== 'distance_time' && form.metric !== 'custom'}
            label={t('goals.fields.start')} value={form.startText} onChangeText={(startText) => set({ startText })}
            keyboardType={keyboard} placeholder={t('goals.fields.optional')} suffix={suffix}
          />
        ) : null}
        <FieldRow
          first={form.metric === 'sessions_per_week'}
          label={t('goals.fields.target')} value={form.targetText} onChangeText={(targetText) => set({ targetText })}
          keyboardType={keyboard} placeholder={form.metric === 'custom' ? t('goals.fields.optional') : placeholder(form.metric, units)}
          suffix={suffix}
        />
        {isManual(form.metric) ? (
          <FieldRow label={t('goals.fields.latest')} value={form.latestText} onChangeText={(latestText) => set({ latestText })}
            keyboardType={keyboard} placeholder={t('goals.fields.optional')} suffix={suffix} />
        ) : null}
      </Section>

      <View style={{ marginTop: space.xl }}>
        <T variant="footnote" tone="label2" weight="600" style={{ marginHorizontal: space.xl, marginBottom: space.sm }}>
          {t('goals.fields.by').toUpperCase()}
        </T>
        <ChipBar
          options={dateOptions}
          value={form.targetDate ?? 'none'}
          onChange={(v) => set({ targetDate: v === 'none' ? null : v })}
        />
        {form.targetDate ? (
          <T variant="footnote" tone="label2" style={{ marginHorizontal: space.xl, marginTop: space.sm }}>
            {date(form.targetDate, 'dayMonth')}
          </T>
        ) : null}
      </View>

      <Section>
        <FieldRow
          first label={t('goals.fields.title')}
          value={form.titleTouched ? form.title : ''}
          onChangeText={(title) => set({ title, titleTouched: title.trim() !== '' })}
          placeholder={suggested}
        />
        <FieldRow label={t('goals.fields.notes')} value={form.notes} onChangeText={(notes) => set({ notes })}
          placeholder={t('goals.fields.notesPlaceholder')} />
      </Section>
    </>
  );
}

function fieldHint(metric: GoalMetric, t: (k: TKey) => string): string | undefined {
  switch (metric) {
    case 'lift_1rm': return t('goals.hints.liftStart');
    case 'sessions_per_week': return t('goals.hints.sessions');
    case 'distance_time': return `${t('goals.hints.time')} ${t('goals.hints.manual')}`;
    case 'custom': return t('goals.hints.manual');
    default: return t('goals.hints.start');
  }
}

/** The title the form would save, for the field's placeholder. */
function suggestTitleFor(form: GoalForm, units: Units, t: (k: TKey, p?: Record<string, string | number>) => string): string {
  // The same parsers the save path uses, so the placeholder is the title
  // that would be saved.
  const parse = (text: string) => (text.trim() === '' ? null : parseValue(form.metric, text, units));
  const km = form.metric === 'distance_time' ? parseNumber(form.distanceText) : null;
  const distanceMetres = km !== null && km > 0 ? Math.round(km * 1000) : null;
  return suggestTitle(t, {
    kind: form.kind, metric: form.metric, baselineValue: parse(form.startText), targetValue: parse(form.targetText),
    site: form.site, distanceMetres, customUnit: form.customUnit, exerciseName: form.exerciseName,
  }, units);
}

/* ───────────────────────────── the card ───────────────────────────── */

const PACE_HUE: Record<Pace, Hue> = {
  reached: 'green', on_track: 'tint', behind: 'orange', no_data: 'gray', no_target: 'gray', closed: 'gray',
};

/**
 * One goal and how it is going: a bar from start to target, where the client
 * is now, and whether that is ahead of or behind a straight line to the date.
 */
export function GoalCard({ goal, units, onPress }: {
  goal: GoalWithProgress;
  units: Units;
  onPress?: () => void;
}) {
  const { t, date } = useT();
  const { c } = useTheme();
  const info = kindInfo(goal.kind);
  const p = goal.progress;
  const ctx = { units, customUnit: goal.customUnit };

  const paceLabel = goal.status === 'achieved' ? t('goals.pace.achieved')
    : goal.status === 'abandoned' ? t('goals.pace.abandoned')
      : t(`goals.pace.${p.pace}` as TKey);
  const paceHue: Hue = goal.status === 'achieved' ? 'green' : PACE_HUE[p.pace];

  const lines: string[] = [];
  if (goal.status === 'achieved' && goal.achievedAt) {
    lines.push(t('goals.progress.achievedOn', { date: date(goal.achievedAt, 'short') }));
  } else if (goal.status === 'active') {
    if (p.current !== null && goal.targetValue !== null) {
      lines.push(t('goals.progress.nowOf', {
        current: formatValue(goal.metric, p.current, ctx), target: formatValue(goal.metric, goal.targetValue, ctx),
      }));
    } else if (goal.targetValue !== null) {
      lines.push(t('goals.progress.target', { value: formatValue(goal.metric, goal.targetValue, ctx) }));
    }
    if (p.daysLeft !== null && p.pace !== 'reached') {
      lines.push(p.daysLeft > 0 ? t('goals.progress.daysLeft', { count: p.daysLeft })
        : p.daysLeft === 0 ? t('goals.progress.dueToday')
          : t('goals.progress.overdue', { count: -p.daysLeft }));
    }
    if (p.pace === 'behind' && p.neededPerWeek !== null && goal.metric !== 'sessions_per_week') {
      lines.push(t('goals.progress.needed', { value: formatValue(goal.metric, Math.abs(Math.round(p.neededPerWeek)), ctx) }));
    }
  }
  const title = goalTitle(goal);
  const detail = [
    goal.metric === 'lift_1rm' && goal.exerciseName ? shipped(goal.exerciseName) : null,
    goal.metric === 'distance_time' && goal.distanceMetres ? formatDistance(goal.distanceMetres) : null,
    goal.metric === 'circumference' && goal.site ? siteLabel(goal.site, t) : null,
  ].filter(Boolean).join(' · ');

  const body = (
    <VStack gap={space.sm}>
      <HStack gap={space.md}>
        <IconBubble icon={info.icon} hue={goal.status === 'active' ? info.hue : 'gray'} size={40} />
        <VStack gap={0} style={{ flex: 1 }}>
          <T variant="headline" lines={2}>{title}</T>
          <T variant="footnote" tone="label2" lines={1}>
            {detail || t(`goals.kinds.${goal.kind}.title` as TKey)}
          </T>
        </VStack>
        <Tag label={paceLabel} hue={paceHue} icon={p.pace === 'reached' || goal.status === 'achieved' ? 'trophy' : undefined} />
      </HStack>
      {goal.status === 'active' && p.fraction !== null ? (
        <View>
          <ProgressBar value={p.fraction} hue={PACE_HUE[p.pace]} height={8} />
          {p.expected !== null && p.expected > 0 && p.expected < 1 ? (
            // Where a straight line to the date says they should be today.
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{ position: 'absolute', start: `${p.expected * 100}%`, top: -3, width: 2, height: 14, borderRadius: 1, backgroundColor: c.label3 }}
            />
          ) : null}
        </View>
      ) : null}
      {lines.length ? <T variant="footnote" tone="label2">{lines.join(' · ')}</T> : null}
    </VStack>
  );

  if (!onPress) return <View style={{ padding: space.lg }}>{body}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${paceLabel}. ${lines.join('. ')}`}
      onPress={() => { tap(); onPress(); }}
      style={({ pressed }) => [{ padding: space.lg }, pressed && { backgroundColor: c.fill2 }]}
    >
      {body}
    </Pressable>
  );
}
