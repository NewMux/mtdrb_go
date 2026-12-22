/** One progress photo: look at it, move it to the right pose or day, or delete it. */

import React, { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import { correctPhoto, deletePhoto, photoById, POSES, retryPhoto, type Pose, type ProgressPhoto } from '@/features/photos';
import { useT } from '@/i18n';
import { localDay } from '@/lib/day';
import { photoFiles } from '@/lib/photo-files';
import { DEMO, useApp, useQuery } from '@/state/app';
import { Banner, Body, Button, EmptyState, Section, Segmented, Spacer, tap } from '@/ui/components';
import { DateRow } from '@/ui/date-picker';
import { PhotoView } from '@/ui/photo';
import { ActionSheet } from '@/ui/sheet';
import { space } from '@/ui/theme';

export default function PhotoScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useT();
  const photo = useQuery((d) => photoById(d, id), [id]);
  if (photo.data) return <PhotoForm key={photo.data.state} photo={photo.data} />;
  return <Body>{photo.loading ? null : <EmptyState icon="photo" title={t('photos.gone')} />}</Body>;
}

function PhotoForm({ photo }: { photo: ProgressPhoto }) {
  const { db, api, touch, syncNow } = useApp();
  const i18n = useT();
  const { t, date } = i18n;
  const router = useRouter();
  const [pose, setPose] = useState<Pose>(photo.pose);
  const [takenOn, setTakenOn] = useState(photo.takenOn);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // Why it did not upload, if it did not.
  const problem = useQuery((d) => d.selectOne<{ problem: string | null }>('SELECT problem FROM photo_queue WHERE id = ?', [photo.id]), [photo.id]).data?.problem;
  const changed = pose !== photo.pose || takenOn !== photo.takenOn;

  const run = async (work: () => Promise<void>) => {
    if (DEMO) { setNote(t('settings.demoNote')); return; }
    setBusy(true);
    setNote(null);
    try {
      await work();
      tap('success');
      touch();
      router.back();
    } catch (cause) {
      setNote(cause instanceof NetworkError ? t('photos.needsSignal') : describeError(cause, i18n));
      setBusy(false);
    }
  };

  return (
    <Body>
      <View style={{ paddingHorizontal: space.lg }}>
        <PhotoView photo={photo} fit="contain" label={t('photos.view', { pose: t(`photos.poses.${photo.pose}`), date: date(photo.takenOn, 'dayMonth') })} />
      </View>
      {photo.state === 'waiting' ? <Banner tone="orange" icon="offline" message={t('photos.waiting')} style={{ marginHorizontal: space.lg, marginTop: space.lg }} /> : null}
      {photo.state === 'failed' ? (
        <Banner tone="red" title={t('photos.failed')} message={t(`photos.problems.${(problem ?? 'refused') as 'refused'}`)} style={{ marginHorizontal: space.lg, marginTop: space.lg }} />
      ) : null}
      <Section title={t('photos.pose')} plain>
        <Segmented options={POSES.map((p) => ({ value: p, label: t(`photos.poses.${p}`) }))} value={pose} onChange={setPose} />
      </Section>
      <Section>
        <DateRow first label={t('photos.takenOn')} value={takenOn} max={localDay()} onChange={(day) => { if (day) setTakenOn(day); }} />
      </Section>
      <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
        {note ? <Banner tone={DEMO ? 'gray' : 'red'} message={note} /> : null}
        {photo.state === 'failed' ? (
          <Button label={t('photos.retry')} icon="sync" full busy={busy} onPress={() => { void run(async () => { await retryPhoto(db!, photo.id); void syncNow(); }); }} />
        ) : null}
        <Button label={t('photos.save')} variant="filled" full busy={busy} disabled={!changed} onPress={() => { void run(() => correctPhoto(db!, api, photo.id, { pose, takenOn })); }} />
        <Button label={t('photos.remove')} variant="plain" hue="red" full disabled={busy} onPress={() => setAsking(true)} />
      </View>
      <Spacer />
      <ActionSheet
        visible={asking}
        title={t('photos.removeTitle')}
        message={t('photos.removeBody')}
        onClose={() => setAsking(false)}
        actions={[{ label: t('photos.remove'), icon: 'trash', destructive: true, onPress: () => { setAsking(false); void run(() => deletePhoto(db!, api, photoFiles, photo.id)); } }]}
      />
    </Body>
  );
}
