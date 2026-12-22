/**
 * Logging or editing an injury.
 *
 * Where it is, which side, how bad, and what to keep away from. Picking the
 * area ticks the movement patterns a trainer would usually avoid for it (a
 * knee: squats and lunges), so the common case is two taps; the trainer
 * unticks what their client's physio has cleared and can name individual
 * exercises on top. Those choices are what the logger warns from.
 *
 * Saved offline like everything else. A new injury can be entered as
 * recovering or already resolved (history worth knowing about); after that
 * its status changes from the profile, never from this form.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import {
  BODY_AREAS, MOVEMENT_PATTERNS, SIDES, SUGGESTED_AVOID, injuryById, injuryError, isSuggestedAvoid, saveInjury,
  type BodyArea, type InjuryDraft, type InjuryError, type InjuryStatus, type MovementPattern, type Severity, type Side,
} from '@/features/notes';
import { searchExercises } from '@/features/queries';
import { addLocalDays, localDay } from '@/lib/day';
import { useT, type TKey } from '@/i18n';
import { shipped } from '@/i18n/library';
import { useApp, useQuery } from '@/state/app';
import { useAction } from '@/state/notice';
import {
  Banner, Body, Button, ChipBar, Field, ListRow, SearchField, Section, Segmented, T, tap,
} from '@/ui/components';
import { Icon } from '@/ui/icon';
import { MultiChips, injuryText } from '@/ui/notes';
import { space, TOUCH, useTheme } from '@/ui/theme';

export default function InjuryScreen() {
  const params = useLocalSearchParams<{ client: string; injury?: string }>();
  const { db, touch, syncNow } = useApp();
  const { t } = useT();
  const text = injuryText(t);
  const router = useRouter();
  const { c } = useTheme();

  const existing = useQuery((d) => (params.injury ? injuryById(d, params.injury) : Promise.resolve(null)), [params.injury]);
  const [draft, setDraft] = useState<InjuryDraft | null>(params.injury ? null : {
    clientId: params.client, bodyArea: 'knee', side: 'left', title: '', description: '', severity: 1,
    avoidCategories: [...SUGGESTED_AVOID.knee], avoidExerciseIds: [], onsetOn: localDay(), status: 'active',
  });
  const [titleTouched, setTitleTouched] = useState(Boolean(params.injury));
  const [error, setError] = useState<InjuryError | null>(null);
  const { busy, run } = useAction();
  const [search, setSearch] = useState('');
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    if (existing.data && !draft) {
      setDraft({ ...existing.data });
      // A name that is only the place ("Left knee") keeps following it.
      setTitleTouched(existing.data.title !== injuryText(t).place(existing.data));
    }
  }, [existing.data, draft, t]);

  const results = useQuery((d) => (picking ? searchExercises(d, search, 20) : Promise.resolve([])), [picking, search]);
  const chosen = useQuery(async (d) => {
    const ids = draft?.avoidExerciseIds ?? [];
    if (ids.length === 0) return [];
    return d.select<{ id: string; name: string }>(
      `SELECT id, name FROM exercises WHERE id IN (${ids.map(() => '?').join(', ')}) ORDER BY name`, ids);
  }, [draft?.avoidExerciseIds.join(',')]);

  const onsetOptions = useMemo(() => {
    const today = new Date();
    const ago = (days: number) => localDay(addLocalDays(today, -days));
    const opts = [
      { value: ago(0), label: t('injuries.onsetOptions.today') },
      { value: ago(7), label: t('injuries.onsetOptions.week') },
      { value: ago(14), label: t('injuries.onsetOptions.twoWeeks') },
      { value: ago(30), label: t('injuries.onsetOptions.month') },
      { value: ago(91), label: t('injuries.onsetOptions.threeMonths') },
      { value: ago(365), label: t('injuries.onsetOptions.year') },
    ];
    // An edited injury keeps the day it was given, even if it is none of these.
    if (draft?.onsetOn && !opts.some((o) => o.value === draft.onsetOn)) {
      opts.unshift({ value: draft.onsetOn, label: draft.onsetOn });
    }
    return [...opts, { value: 'unknown', label: t('injuries.onsetUnknown') }];
  }, [t, draft?.onsetOn]);

  if (!draft) {
    return <><Stack.Screen options={{ title: t('injuries.editInjury') }} /><Body><T variant="body" tone="label2" align="center">{t('common.loading')}</T></Body></>;
  }

  const set = (patch: Partial<InjuryDraft>) => { setDraft({ ...draft, ...patch }); setError(null); };
  // "Other" says nothing as a name, so that one is the trainer's to give.
  const autoTitle = (area: BodyArea, side: Side) => (area === 'other' ? '' : text.place({ bodyArea: area, side }));
  const title = titleTouched ? draft.title : autoTitle(draft.bodyArea, draft.side);

  const pickArea = (area: BodyArea) => {
    // A new area brings its usual patterns, unless the trainer has already
    // chosen their own for this injury.
    const untouched = isSuggestedAvoid(draft.bodyArea, draft.avoidCategories);
    set({ bodyArea: area, avoidCategories: untouched ? [...SUGGESTED_AVOID[area]] : draft.avoidCategories });
  };

  const save = () => run(async () => {
    if (!db) return;
    const final = { ...draft, title };
    const problem = injuryError(final);
    if (problem) { setError(problem); return; }
    await saveInjury(db, final);
    tap('success');
    touch();
    void syncNow();
    router.back();
  });

  return (
    <>
      <Stack.Screen options={{ title: params.injury ? t('injuries.editInjury') : t('injuries.newInjury') }} />
      <Body keyboard>
        <Section title={t('injuries.area')} plain>
          {/* Wrapped, not scrolled: the chosen area must be in view. */}
          <MultiChips<BodyArea>
            hue="tint"
            value={[draft.bodyArea]}
            onChange={(next) => { const area = next.find((a) => a !== draft.bodyArea); if (area) pickArea(area); }}
            options={BODY_AREAS.map((a) => ({ value: a, label: text.area(a) }))}
          />
        </Section>

        <Section title={t('injuries.side')} plain>
          <Segmented<Side>
            value={draft.side}
            onChange={(side) => set({ side })}
            options={SIDES.map((s) => ({ value: s, label: text.side(s) }))}
          />
        </Section>

        <Section title={t('injuries.severityLabel')} plain>
          <Segmented<'1' | '2' | '3'>
            value={String(draft.severity) as '1' | '2' | '3'}
            onChange={(v) => set({ severity: Number(v) as Severity })}
            options={([1, 2, 3] as Severity[]).map((s) => ({ value: String(s) as '1' | '2' | '3', label: text.severity(s) }))}
          />
        </Section>

        {!params.injury ? (
          <Section title={t('injuries.statusLabel')} plain>
            <Segmented<InjuryStatus>
              value={draft.status ?? 'active'}
              onChange={(status) => set({ status })}
              options={(['active', 'recovering', 'resolved'] as InjuryStatus[]).map((s) => ({ value: s, label: t(`injuries.statuses.${s}` as TKey) }))}
            />
          </Section>
        ) : null}

        <Section plain footer={t('injuries.noteFooter')}>
          <Field
            label={t('injuries.name')}
            value={title}
            placeholder={t('injuries.namePlaceholder')}
            onChangeText={(v) => { setTitleTouched(true); set({ title: v }); }}
          />
          <View style={{ height: space.md }} />
          <Field
            label={t('injuries.note')}
            value={draft.description}
            placeholder={t('injuries.notePlaceholder')}
            onChangeText={(description) => set({ description })}
            multiline
          />
        </Section>

        <Section title={t('injuries.onset')} plain>
          <View style={{ marginHorizontal: -space.lg }}>
            <ChipBar
              value={draft.onsetOn ?? 'unknown'}
              onChange={(v) => set({ onsetOn: v === 'unknown' ? null : v })}
              options={onsetOptions}
            />
          </View>
        </Section>

        <Section title={t('injuries.avoid')} footer={t('injuries.avoidFooter')} plain>
          <MultiChips<MovementPattern>
            value={draft.avoidCategories}
            onChange={(avoidCategories) => set({ avoidCategories })}
            options={MOVEMENT_PATTERNS.map((p) => ({ value: p, label: text.pattern(p) }))}
          />
        </Section>

        <Section title={t('injuries.avoidExercises')} action={picking ? t('common.done') : t('injuries.addExercise')} onAction={() => setPicking(!picking)}>
          {(chosen.data ?? []).map((e, i) => (
            <ListRow
              key={e.id}
              first={i === 0}
              icon="strength"
              hue="red"
              title={shipped(e.name)}
              accessory="none"
              trailing={(
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('injuries.removeExercise', { name: shipped(e.name) })}
                  onPress={() => set({ avoidExerciseIds: draft.avoidExerciseIds.filter((x) => x !== e.id) })}
                  style={{ width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' }}
                >
                  <Icon name="closeCircle" size={20} color={c.label3} />
                </Pressable>
              )}
            />
          ))}
          {picking ? (
            <View style={{ padding: space.md, borderTopWidth: (chosen.data ?? []).length ? 0.5 : 0, borderTopColor: c.separator }}>
              <SearchField value={search} onChangeText={setSearch} placeholder={t('injuries.searchExercises')} />
            </View>
          ) : (chosen.data ?? []).length === 0 ? (
            <ListRow first title={t('injuries.addExercise')} titleTone="tint" icon="plus" onPress={() => setPicking(true)} accessory="none" />
          ) : null}
          {picking ? (results.data ?? [])
            .filter((e) => !draft.avoidExerciseIds.includes(e.id))
            .map((e) => (
              <ListRow
                key={e.id}
                title={shipped(e.name)}
                subtitle={(MOVEMENT_PATTERNS as readonly string[]).includes(e.category) ? text.pattern(e.category) : undefined}
                accessory="none"
                onPress={() => { tap('select'); set({ avoidExerciseIds: [...draft.avoidExerciseIds, e.id] }); }}
              />
            )) : null}
        </Section>

        {error ? (
          <Banner style={{ marginHorizontal: space.lg, marginTop: space.lg }} tone="red" message={t(`injuries.invalid.${error}` as TKey)} />
        ) : null}

        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>
          <Button label={t('injuries.save')} variant="filled" full busy={busy} onPress={() => { void save(); }} />
        </View>
      </Body>
    </>
  );
}
