/**
 * Writing or editing a coach note.
 *
 * A note is dated when it is written and stays there in the timeline when it
 * is edited. Its kind says what it records: a plain note, a check-in (how
 * the client says they are doing) or a session note, which opening this from
 * a finished workout links to that workout.
 */

import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { NOTE_KINDS, deleteNote, noteById, noteError, saveNote, type NoteKind } from '@/features/notes';
import { useT, type TKey } from '@/i18n';
import { useApp, useQuery } from '@/state/app';
import { useAction, useAttempt } from '@/state/notice';
import { Banner, Body, Button, Field, Section, Segmented, ToggleRow, tap } from '@/ui/components';
import { ActionSheet } from '@/ui/sheet';
import { space } from '@/ui/theme';

export default function NoteScreen() {
  const params = useLocalSearchParams<{ client: string; note?: string; workout?: string; kind?: NoteKind }>();
  const { db, touch, syncNow } = useApp();
  const { t } = useT();
  const router = useRouter();

  const existing = useQuery((d) => (params.note ? noteById(d, params.note) : Promise.resolve(null)), [params.note]);
  const [kind, setKind] = useState<NoteKind>(params.kind ?? (params.workout ? 'session' : 'note'));
  const [body, setBody] = useState('');
  const [pinned, setPinned] = useState(false);
  const [loaded, setLoaded] = useState(!params.note);
  const [error, setError] = useState<'empty' | 'tooLong' | null>(null);
  const attempt = useAttempt();
  const { busy, run } = useAction();
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (existing.data && !loaded) {
      setKind(existing.data.kind);
      setBody(existing.data.body);
      setPinned(existing.data.pinned);
      setLoaded(true);
    }
  }, [existing.data, loaded]);

  const save = () => run(async () => {
    if (!db) return;
    const draft = {
      id: params.note, clientId: params.client, kind, body, pinned,
      sessionId: existing.data?.sessionId ?? null,
      workoutId: existing.data?.workoutId ?? params.workout ?? null,
    };
    const problem = noteError(draft);
    if (problem) { setError(problem); return; }
    await saveNote(db, draft);
    tap('success');
    touch();
    void syncNow();
    router.back();
  });

  const remove = () => attempt(async () => {
    if (!db || !params.note) return;
    await deleteNote(db, params.note);
    touch();
    void syncNow();
    router.back();
  });

  return (
    <>
      <Stack.Screen options={{ title: params.note ? t('notes.editNote') : t('notes.newNote') }} />
      <Body keyboard>
        <Section plain footer={t('notes.kindHint')}>
          <Segmented<NoteKind>
            value={kind}
            onChange={setKind}
            options={NOTE_KINDS.map((k) => ({ value: k, label: t(`notes.kinds.${k}` as TKey) }))}
          />
        </Section>
        <Section plain>
          {loaded ? (
            <Field
              value={body}
              onChangeText={(v) => { setBody(v); setError(null); }}
              placeholder={t('notes.placeholder')}
              multiline
              autoFocus={!params.note}
            />
          ) : null}
        </Section>
        <Section>
          <ToggleRow first icon="star" hue="yellow" title={t('notes.pin')} value={pinned} onChange={setPinned} />
        </Section>

        {error ? (
          <Banner style={{ marginHorizontal: space.lg, marginTop: space.lg }} tone="red" message={t(`notes.invalid.${error}` as TKey)} />
        ) : null}

        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
          <Button label={t('notes.save')} variant="filled" full busy={busy} onPress={() => { void save(); }} />
          {params.note ? (
            <Button label={t('common.delete')} icon="trash" variant="tinted" hue="red" full onPress={() => setConfirmDelete(true)} />
          ) : null}
        </View>
      </Body>

      <ActionSheet
        visible={confirmDelete}
        title={t('notes.deleteTitle')}
        message={t('notes.deleteBody')}
        onClose={() => setConfirmDelete(false)}
        actions={[{ label: t('common.delete'), icon: 'trash', destructive: true, onPress: () => { void remove(); } }]}
      />
    </>
  );
}
