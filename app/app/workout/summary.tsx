/**
 * The end of a workout: what was done, and anything worth celebrating.
 *
 * A client who sees their numbers go up keeps coming back, so the summary
 * leads to a recap to send them: a page or a message, no app or login needed.
 */

import React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { slotRecords } from '@/features/logger';
import { workoutSets } from '@/features/queries';
import { workoutRecords } from '@/features/shares';
import { useT } from '@/i18n';
import { shipped } from '@/i18n/library';
import { useApp, useQuery } from '@/state/app';
import { Body, Button, Card, HStack, IconBubble, ListRow, Section, T, VStack } from '@/ui/components';
import { load as formatLoad, unitLabel } from '@/ui/format';
import { space } from '@/ui/theme';

export default function SummaryScreen() {
  const { id, name, minutes } = useLocalSearchParams<{ id: string; name?: string; minutes?: string }>();
  const { prefs } = useApp();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const units = prefs.units;

  const { t, number } = useT();
  const sets = useQuery((d) => workoutSets(d, id), [id]);
  const slots = useQuery((d) => slotRecords(d, id), [id]);
  const client = useQuery((d) => d.selectOne<{ client_id: string }>(`SELECT client_id FROM workout_sessions WHERE id = ?`, [id]), [id]);
  const records = useQuery((d) => workoutRecords(d, id), [id]);

  const done = (sets.data ?? []).filter((x) => x.completed === 1 && x.isWarmup !== 1);
  const volume = done.reduce((n, x) => n + (x.reps ?? 0) * (x.loadGrams ?? 0), 0);
  const lifts = new Map<string, { name: string; sets: number; top: { load: number; reps: number } | null }>();
  for (const x of done) {
    const cur = lifts.get(x.exerciseId) ?? { name: x.exerciseName, sets: 0, top: null };
    cur.sets += 1;
    if (x.loadGrams && (!cur.top || x.loadGrams > cur.top.load)) cur.top = { load: x.loadGrams, reps: x.reps ?? 0 };
    lifts.set(x.exerciseId, cur);
  }
  // Seen here by the trainer. The recap leaves them out unless asked: a
  // coaching note is not written for the client.
  const notes = (slots.data ?? []).filter((x) => x.notes);
  const insteadOf = new Map((slots.data ?? []).flatMap((x) => (x.swappedFromName ? [[x.exerciseId, x.swappedFromName] as const] : [])));
  const prs = records.data ?? [];

  return (
    <Body contentStyle={{ paddingTop: insets.top + space.xl }}>
      <VStack align="center" gap={space.sm} style={{ paddingHorizontal: space.xl }}>
        <IconBubble icon={prs.length ? 'trophy' : 'checkCircle'} hue={prs.length ? 'yellow' : 'green'} size={80} />
        <T variant="largeTitle" align="center">{t('workoutDone.title')}</T>
        <T variant="body" tone="label2" align="center">{name ?? t('client.title')}{minutes ? ` · ${t('counts.minutes', { count: Number(minutes) })}` : ''}</T>
      </VStack>

      <View style={{ flexDirection: 'row', gap: space.md, marginHorizontal: space.lg, marginTop: space.xl }}>
        {[
          { k: number(done.length), v: t('workoutDone.sets', { count: done.length }) },
          { k: number(Math.round(volume / (units === 'kg' ? 1000 : 453.59237))), v: t('workoutDone.moved', { unit: unitLabel(units) }) },
          { k: number(prs.length), v: t('workoutDone.records', { count: prs.length }) },
        ].map((m) => (
          <Card key={m.v} style={{ flex: 1, alignItems: 'center' }}>
            <T variant="metricSmall">{m.k}</T>
            <T variant="footnote" tone="label2">{m.v}</T>
          </Card>
        ))}
      </View>

      {prs.length ? (
        <Section title={t('workoutDone.recordsTitle')}>
          {prs.map((p, i) => <ListRow key={i} first={i === 0} icon="trophy" hue="yellow" title={shipped(p.exercise)} subtitle={t('workoutDone.best')} accessory="none" />)}
        </Section>
      ) : null}

      <Section title={t('titles.exercises')}>
        {[...lifts].map(([exerciseId, l], i) => (
          <ListRow key={exerciseId} first={i === 0} icon="strength" hue="orange" title={shipped(l.name)}
            subtitle={[t('counts.sets', { count: l.sets }), insteadOf.has(exerciseId) ? t('logger.insteadOf', { exercise: shipped(insteadOf.get(exerciseId)!) }) : null].filter(Boolean).join(' · ')}
            value={l.top ? `${formatLoad(l.top.load, units)} × ${l.top.reps}` : undefined} accessory="none" />
        ))}
        {lifts.size === 0 ? <ListRow first title={t('workoutDone.noSets')} titleTone="label2" accessory="none" /> : null}
      </Section>

      {notes.length ? (
        <Section title={t('logger.exerciseNotes')}>
          <Card>
            <VStack gap={space.md}>
              {notes.map((n) => (
                <VStack key={n.slotId} gap={2}>
                  <T variant="footnote" tone="label2" weight="600">{shipped(n.exerciseName)}</T>
                  <T variant="body">{n.notes}</T>
                </VStack>
              ))}
            </VStack>
          </Card>
        </Section>
      ) : null}

      {client.data ? (
        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>
          <Button
            label={t('notes.addAfterWorkout')} icon="note" variant="gray" full
            onPress={() => router.push({ pathname: '/client/note', params: { client: client.data!.client_id, workout: id } })}
          />
        </View>
      ) : null}

      <HStack gap={space.sm} style={{ paddingHorizontal: space.lg, marginTop: space.md }}>
        <Button label={t('shares.sendToClient')} icon="share" variant="tinted" style={{ flex: 1 }} full disabled={done.length === 0}
          onPress={() => router.push({ pathname: '/workout/share', params: { id, ...(minutes ? { minutes } : {}) } })} />
        <Button label={t('common.done')} variant="filled" style={{ flex: 1 }} full onPress={() => router.back()} />
      </HStack>
    </Body>
  );
}
