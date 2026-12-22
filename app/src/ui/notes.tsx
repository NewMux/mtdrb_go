/**
 * The pieces notes, injuries and tags are drawn with, shared by the client
 * profile, Today's session prep card and the logger.
 *
 * Injury wording is built here once — "Left knee · Moderate · since 20 Apr" —
 * so the three places a trainer meets an injury describe it the same way.
 */

import React from 'react';
import { Pressable, View } from 'react-native';

import type {
  BodyArea, Contraindication, Injury, MovementPattern, Note, SessionPrep, Severity, Side, TagRow,
} from '@/features/notes';
import { tagHue } from '@/features/notes';
import { useT, type I18n, type TKey } from '@/i18n';
import { Banner, HStack, Tag, T, tap, textColor, VStack } from './components';
import { Icon } from './icon';
import { radius, space, TOUCH, useTheme, wash, type Hue } from './theme';

const SEVERITY_KEY: Record<Severity, 'mild' | 'moderate' | 'severe'> = { 1: 'mild', 2: 'moderate', 3: 'severe' };

/** Hue for a severity: the more it hurts, the louder the flag. */
export function severityHue(severity: Severity): Hue {
  return severity >= 3 ? 'red' : severity === 2 ? 'orange' : 'yellow';
}

/** The words for an injury's fields, in the current language. */
export function injuryText(t: I18n['t']) {
  const area = (a: BodyArea) => t(`injuries.areas.${a === 'other' ? 'elsewhere' : a}` as TKey);
  const side = (s: Side) => t(`injuries.sides.${s}` as TKey);
  const severity = (s: Severity) => t(`injuries.severity.${SEVERITY_KEY[s]}` as TKey);
  const pattern = (p: MovementPattern | string) => t(`injuries.patterns.${p}` as TKey);
  /** "Left knee", "Hip, both sides", or just "Knee" when it is not sided. */
  const place = (i: Pick<Injury, 'bodyArea' | 'side'>) => (i.side === 'none' || i.bodyArea === 'other'
    ? area(i.bodyArea)
    : i.side === 'both' ? t('injuries.bothSides', { area: area(i.bodyArea) })
    : t('injuries.defaultTitle', { side: side(i.side), area: area(i.bodyArea).toLowerCase() }));
  /** The place, or the injury's own name when the area is only "Other". */
  const flag = (i: Pick<Injury, 'bodyArea' | 'side' | 'title'>) => (i.bodyArea === 'other' ? i.title : place(i));
  /** Place and name, said once when the name is only the place. */
  const full = (i: Pick<Injury, 'bodyArea' | 'side' | 'title'>) => {
    const short = flag(i);
    return short === i.title ? short : `${short} — ${i.title}`;
  };
  return { area, side, severity, pattern, place, flag, full };
}

/** "Left knee · Moderate · since 20 Apr". */
export function useInjuryLine() {
  const { t, date } = useT();
  const text = injuryText(t);
  return (i: Injury): string => [
    text.place(i),
    text.severity(i.severity),
    i.status === 'resolved' && i.resolvedOn ? t('injuries.resolvedOn', { date: date(i.resolvedOn, 'short') })
      : i.onsetOn ? t('injuries.since', { date: date(i.onsetOn, 'short') }) : null,
  ].filter(Boolean).join(' · ');
}

/** A client's current injuries as red flags, for a header or a card. */
export function InjuryFlags({ injuries }: { injuries: Injury[] }) {
  const { t } = useT();
  const text = injuryText(t);
  if (injuries.length === 0) return null;
  return (
    <>
      {injuries.map((i) => (
        <Tag key={i.id} label={text.flag(i)} hue={severityHue(i.severity)} icon="bandage" />
      ))}
    </>
  );
}

/** A client's tags as coloured chips. */
export function TagChips({ tags }: { tags: TagRow[] }) {
  if (tags.length === 0) return null;
  return <>{tags.map((tag) => <Tag key={tag.id} label={tag.name} hue={tagHue(tag.colour)} icon="tag" />)}</>;
}

/**
 * The logger's warning for one exercise: which injury, and why — the
 * pattern it loads or because it is named — with the most severe first.
 */
export function InjuryWarning({ exercise, hits, style, onSwap }: {
  exercise: string; hits: Contraindication[]; style?: object;
  /** Offers the swap itself, where the exercise can be swapped. */
  onSwap?: () => void;
}) {
  const { t } = useT();
  const text = injuryText(t);
  const first = hits[0];
  if (!first) return null;
  const more = hits.length - 1;
  const why = first.reason === 'exercise'
    ? t('injuries.warningExercise', { exercise, severity: text.severity(first.injury.severity).toLowerCase() })
    : t('injuries.warningPattern', {
      exercise, pattern: text.pattern(first.category ?? '').toLowerCase(),
      severity: text.severity(first.injury.severity).toLowerCase(),
    });
  return (
    <Banner
      style={style}
      tone={first.injury.severity >= 2 ? 'red' : 'orange'}
      icon="bandage"
      title={t('injuries.warningTitle', { injury: text.full(first.injury) })}
      message={[why, more > 0 ? t('injuries.warningMore', { count: more }) : null, t('injuries.swapHint')].filter(Boolean).join(' ')}
      action={onSwap ? t('logger.swapAction') : undefined}
      onAction={onSwap}
    />
  );
}

/**
 * Chips to pick several values, wrapping, each a full touch target. Used for
 * the movement patterns an injury rules out.
 */
export function MultiChips<V extends string>({ options, value, onChange, hue = 'red' }: {
  options: readonly { value: V; label: string }[];
  value: readonly V[];
  onChange: (next: V[]) => void;
  hue?: Hue;
}) {
  const { c } = useTheme();
  const color = (c as unknown as Record<string, string>)[hue === 'tint' ? 'tint' : hue] ?? c.tint;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <Pressable
            key={o.value}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on }}
            accessibilityLabel={o.label}
            onPress={() => {
              tap('select');
              onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value]);
            }}
            style={({ pressed }) => ({
              flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: TOUCH, paddingHorizontal: 14,
              borderRadius: radius.pill, backgroundColor: on ? wash(color, 0.18) : c.fill2,
              borderWidth: 1.5, borderColor: on ? color : 'transparent', opacity: pressed ? 0.7 : 1,
            })}
          >
            {on ? <Icon name="check" size={13} color={color} weight="bold" /> : null}
            <T variant="subhead" weight="600" style={on ? { color: textColor(c, hue) } : undefined}>{o.label}</T>
          </Pressable>
        );
      })}
    </View>
  );
}

/** One note in a timeline: kind and date over the text. */
export function NoteBody({ note, lines }: { note: Note; lines?: number }) {
  const { t, date, time } = useT();
  const { c } = useTheme();
  return (
    <VStack gap={4}>
      <HStack gap={6}>
        {note.pinned ? <Icon name="star" size={12} color={c.yellow} /> : null}
        <T variant="caption" tone="label2" weight="600">
          {`${t(`notes.kinds.${note.kind}` as TKey)} · ${date(note.notedAt, 'medium')} ${time(note.notedAt)}`}
        </T>
      </HStack>
      <T variant="body" lines={lines}>{note.body}</T>
    </VStack>
  );
}

/**
 * Session prep: what hurts, what was said last time, what they are working
 * towards, how the last workout went. Lines only for what is on file.
 */
export function PrepDetails({ prep }: { prep: SessionPrep }) {
  const { t, date } = useT();
  const { c } = useTheme();
  const text = injuryText(t);
  const rows: { key: string; icon: 'bandage' | 'note' | 'target' | 'strength'; hue: Hue; label: string; value: string; lines?: number }[] = [];
  for (const i of prep.injuries) {
    rows.push({
      key: `injury-${i.id}`, icon: 'bandage', hue: severityHue(i.severity), label: t('prep.injuries'),
      value: `${text.full(i)}${i.avoidCategories.length ? ` (${i.avoidCategories.map((p) => text.pattern(p).toLowerCase()).join(t('common.listSeparator'))})` : ''}`,
    });
  }
  if (prep.latestNote) {
    rows.push({ key: 'note', icon: 'note', hue: 'indigo', label: t('prep.lastNote'), value: prep.latestNote.body, lines: 3 });
  }
  if (prep.goal) rows.push({ key: 'goal', icon: 'target', hue: 'green', label: t('prep.goal'), value: prep.goal.title });
  if (prep.lastWorkout) {
    rows.push({
      key: 'workout', icon: 'strength', hue: 'orange', label: t('prep.lastWorkout'),
      value: t('prep.lastWorkoutDetail', {
        date: date(prep.lastWorkout.performedOn, 'medium'),
        sets: t('prep.sets', { count: prep.lastWorkout.sets }),
      }),
    });
  }
  return (
    <VStack gap={space.md}>
      {rows.map((r) => (
        <HStack key={r.key} gap={space.md} align="flex-start">
          <Icon name={r.icon} size={16} color={(c as unknown as Record<string, string>)[r.hue] ?? c.tint} />
          <VStack gap={1} style={{ flex: 1 }}>
            <T variant="caption" tone="label2" weight="600">{r.label}</T>
            <T variant="subhead" lines={r.lines}>{r.value}</T>
          </VStack>
        </HStack>
      ))}
    </VStack>
  );
}
