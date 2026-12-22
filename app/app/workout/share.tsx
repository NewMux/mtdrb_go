/**
 * Sending a client the recap of a workout.
 *
 * Everything the page will say is on this screen first. The coach's own notes
 * are left out until asked for, and when they are in, they are read here
 * exactly as the client will read them.
 */

import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';

import { clientDetail } from '@/features/queries';
import {
  firstName, MAX_MESSAGE, recapText, setText, shareRecap, volumeText, workoutRecap, type RecapOptions,
} from '@/features/shares';
import { useT } from '@/i18n';
import { shipped } from '@/i18n/library';
import { useApp, useQuery } from '@/state/app';
import { Body, EmptyState, Field, ListRow, Section, T, ToggleRow } from '@/ui/components';
import { RecordRows, ShareActions } from '@/ui/shares';
import { space, useTheme } from '@/ui/theme';

export default function ShareWorkoutScreen() {
  const { id, minutes } = useLocalSearchParams<{ id: string; minutes?: string }>();
  const { prefs } = useApp();
  const { c } = useTheme();
  const i18n = useT();
  const { t, date } = i18n;
  const [message, setMessage] = useState('');
  const [includeNotes, setIncludeNotes] = useState(false);

  const options: RecapOptions = {
    message, includeNotes, minutes: Number(minutes) > 0 ? Number(minutes) : null,
    units: prefs.units,
  };
  const page = useQuery((d) => workoutRecap(d, id, { ...options, message: '' }), [id, includeNotes, prefs.units]);
  const hasNotes = useQuery(async (d) => {
    const all = await workoutRecap(d, id, { ...options, message: '', includeNotes: true });
    return !!all?.exercises.some((e) => e.note || e.sets.some((s) => s.note));
  }, [id]);
  const client = useQuery(async (d) => {
    const w = await d.selectOne<{ client: string }>('SELECT client_id AS client FROM workout_sessions WHERE id = ?', [id]);
    return w ? clientDetail(d, w.client) : null;
  }, [id]);

  const recap = page.data;
  const name = firstName(client.data?.fullName ?? '');

  if (!recap || recap.sets === 0) {
    return (
      <>
        <Stack.Screen options={{ title: t('shares.recapTitle') }} />
        <Body>
          {page.loading ? null : <EmptyState icon="strength" title={t('shares.recapEmpty')} message={t('shares.recapEmptyBody')} />}
        </Body>
      </>
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: t('shares.recapTitle') }} />
      <Body keyboard>
        <Section plain footer={t('shares.recapHint', { name })}>
          <Field label={t('shares.message')} value={message} placeholder={t('shares.recapPlaceholder')} multiline
            onChangeText={(v) => setMessage(v.slice(0, MAX_MESSAGE))} />
        </Section>
        {hasNotes.data ? (
          <Section footer={t('shares.notesHint')}>
            <ToggleRow first icon="note" hue="yellow" title={t('shares.includeNotes')} value={includeNotes} onChange={setIncludeNotes} />
          </Section>
        ) : null}

        <Section title={date(recap.performed_on, 'long')}>
          <ListRow first icon="check" hue="green" title={t('shares.workingSets')} value={i18n.number(recap.sets)} valueTone="label" />
          {recap.volume_grams > 0 ? (
            <ListRow icon="scale" hue="tint" title={t('shares.totalLifted')} value={volumeText(recap.volume_grams, recap.units, i18n)} valueTone="label" />
          ) : null}
          {recap.duration_minutes ? (
            <ListRow icon="clock" hue="orange" title={t('shares.time')} value={t('shares.minutes', { count: recap.duration_minutes })} valueTone="label" />
          ) : null}
        </Section>
        <RecordRows records={recap.records} units={recap.units} />
        <Section title={t('shares.exercises')}>
          {recap.exercises.map((e, i) => (
            // Not a ListRow: those cut their second line short, and a note must
            // be read here in full before it is sent.
            <View key={i} style={[{ padding: space.lg, gap: 2 }, i > 0 && { borderTopWidth: 0.5, borderTopColor: c.separator }]}>
              <T variant="body">{shipped(e.name)}</T>
              <T variant="subhead" tone="label2">{e.sets.map((s) => setText(s, recap.units, i18n)).join(t('common.listSeparator'))}</T>
              {[e.note, ...e.sets.map((s) => s.note)].filter(Boolean).map((note, n) => (
                <T key={n} variant="subhead" tone="label2">{note}</T>
              ))}
            </View>
          ))}
        </Section>

        <ShareActions
          label={t('shares.sendRecap')}
          phone={client.data?.phone ?? null}
          version={JSON.stringify([recap, message.trim()])}
          mint={(api) => shareRecap(api, id, options)}
          message={(url) => t('shares.recapMessage', { name, url })}
          text={() => recapText({ ...recap, message: message.trim() }, i18n)}
        />
      </Body>
    </>
  );
}
