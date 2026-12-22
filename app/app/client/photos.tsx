/**
 * A client's progress photos: two of them side by side, a slider to choose
 * which two days, and what the tape and scale said around the same time.
 *
 * Taking one works with no signal; it waits here and uploads by itself.
 * Looking at one already uploaded needs a connection, because this device
 * keeps no copy.
 */

import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { formatValue, siteLabel } from '@/features/goals';
import { ImageError } from '@/features/media';
import { bodyReadings } from '@/features/measurements';
import { busiestPose, changesBetween, clientPhotos, POSES, queuePhoto, type BodyChange, type Pose } from '@/features/photos';
import { useT } from '@/i18n';
import { localDay, parseDay } from '@/lib/day';
import { photoFiles } from '@/lib/photo-files';
import { pickImage } from '@/lib/pick-image';
import { DEMO, useApp, useQuery } from '@/state/app';
import { Banner, Body, Button, Card, EmptyState, HStack, Section, Segmented, Spacer, T, Tag, tap, VStack } from '@/ui/components';
import { DateRow } from '@/ui/date-picker';
import { DateSlider, PhotoView } from '@/ui/photo';
import { withSign } from '@/ui/format';
import { space } from '@/ui/theme';

export default function PhotosScreen() {
  const { client } = useLocalSearchParams<{ client: string }>();
  const { db, touch, syncNow, prefs } = useApp();
  const { t, date } = useT();
  const router = useRouter();
  const photos = useQuery((d) => clientPhotos(d, client), [client]);
  const readings = useQuery((d) => bodyReadings(d, client), [client]);

  const [chosen, setChosen] = useState<Pose | null>(null);
  // By photo rather than by place in the list: one arriving from another
  // device must not change what is being compared.
  const [ends, setEnds] = useState<[string, string] | null>(null);
  const [takenOn, setTakenOn] = useState(localDay());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const all = useMemo(() => photos.data ?? [], [photos.data]);
  const pose = chosen ?? busiestPose(all);
  const shown = useMemo(() => all.filter((p) => p.pose === pose), [all, pose]);
  const poseName = t(`photos.poses.${pose}`);

  // The first and the latest, until the slider is moved.
  const pair = useMemo((): [number, number] => {
    const a = ends ? shown.findIndex((p) => p.id === ends[0]) : -1;
    const b = ends ? shown.findIndex((p) => p.id === ends[1]) : -1;
    return a >= 0 && b > a ? [a, b] : [0, shown.length - 1];
  }, [ends, shown]);
  const before = shown[pair[0]];
  const after = shown[pair[1]];
  const changes = useMemo(
    () => (before && after && before !== after ? changesBetween(readings.data ?? [], before.takenOn, after.takenOn) : []),
    [readings.data, before, after],
  );
  const apart = before && after ? Math.round((parseDay(after.takenOn).getTime() - parseDay(before.takenOn).getTime()) / 86_400_000) : 0;
  const waiting = all.filter((p) => p.state === 'waiting').length;

  const add = useCallback(async (from: 'camera' | 'library') => {
    if (!db) return;
    setProblem(null);
    if (DEMO) { setProblem(t('photos.demo')); return; }
    try {
      const image = await pickImage(from);
      if (image === null) return;
      if (image === 'denied') { setProblem(t('photos.cameraDenied')); return; }
      setBusy(true);
      await queuePhoto(db, photoFiles, { clientId: client, pose, takenOn, image });
      tap('success');
      setEnds(null);
      touch();
      void syncNow();
    } catch (cause) {
      setProblem(t(cause instanceof ImageError && cause.problem !== 'upload' ? `photos.problems.${cause.problem}` : 'photos.problems.file'));
    } finally {
      setBusy(false);
    }
  }, [db, client, pose, takenOn, t, touch, syncNow]);

  const named = (on: string) => t('photos.view', { pose: poseName, date: date(on, 'dayMonth') });
  const changeText = (ch: BodyChange) => {
    const label = ch.metric === 'circumference' ? siteLabel(ch.site!, t) : t(`goals.metrics.${ch.metric}`);
    const by = ch.to - ch.from;
    const amount = formatValue(ch.metric, Math.abs(by), { units: prefs.units });
    return `${label} ${withSign(by, amount)}`;
  };

  return (
    <Body>
      <View style={{ paddingHorizontal: space.lg }}>
        <Segmented options={POSES.map((p) => ({ value: p, label: t(`photos.poses.${p}`) }))} value={pose} onChange={(p) => { setChosen(p); setEnds(null); }} />
      </View>

      {waiting > 0 ? <Banner tone="orange" icon="offline" message={t('photos.waitingNote', { count: waiting })} style={{ marginHorizontal: space.lg, marginTop: space.lg }} /> : null}

      {before && after && before !== after ? (
        <Section title={t('photos.compare')} plain>
          <Card>
            <HStack gap={space.sm} align="flex-start">
              {([['photos.before', before], ['photos.after', after]] as const).map(([label, photo]) => (
                <VStack key={label} gap={space.xs} style={{ flex: 1 }}>
                  <PhotoView photo={photo} label={`${t(label)}: ${named(photo.takenOn)}`} />
                  <T variant="caption" tone="label2" weight="600" align="center">{t(label)}</T>
                  <T variant="footnote" weight="600" align="center">{date(photo.takenOn, 'dayMonth')}</T>
                </VStack>
              ))}
            </HStack>
            {shown.length > 2 ? (
              <DateSlider labels={shown.map((p) => date(p.takenOn, 'dayMonth'))} pair={pair}
                onChange={([a, b]) => setEnds([shown[a]!.id, shown[b]!.id])} />
            ) : <Spacer size={space.sm} />}
            <T variant="footnote" tone="label2" align="center">{t('photos.apart', { count: apart })}</T>
            {changes.length > 0 ? (
              <VStack gap={space.xs} style={{ marginTop: space.md }}>
                <T variant="caption" tone="label2" weight="600">{t('photos.changed')}</T>
                <HStack gap={space.xs} wrap>{changes.map((ch) => <Tag key={`${ch.metric}${ch.site ?? ''}`} label={changeText(ch)} hue="teal" />)}</HStack>
              </VStack>
            ) : null}
          </Card>
        </Section>
      ) : photos.data ? (
        <Section plain>
          <Card>
            <EmptyState icon="photo"
              title={shown.length === 0 ? t('photos.noneFor', { pose: poseName }) : named(shown[0]!.takenOn)}
              message={shown.length === 0 ? t('photos.noneBody') : t('photos.oneMore', { pose: poseName })} />
          </Card>
        </Section>
      ) : null}

      <Section title={t('photos.add')} footer={t('photos.private')}>
        <DateRow first label={t('photos.takenOn')} value={takenOn} max={localDay()} onChange={(day) => { if (day) setTakenOn(day); }} />
      </Section>
      <View style={{ paddingHorizontal: space.lg, marginTop: space.md, gap: space.md }}>
        {problem ? <Banner tone={DEMO ? 'gray' : 'red'} message={problem} /> : null}
        <Button label={t('photos.take')} icon="photo" variant="filled" full busy={busy} onPress={() => { void add('camera'); }} />
        <Button label={t('photos.choose')} icon="layers" full disabled={busy} onPress={() => { void add('library'); }} />
      </View>

      {shown.length > 0 ? (
        <Section title={t('photos.all', { pose: poseName })} plain>
          <HStack gap={space.sm} wrap align="flex-start">
            {[...shown].reverse().map((p) => (
              <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={[named(p.takenOn), p.state === 'stored' ? null : t(`photos.${p.state}`)].filter(Boolean).join(t('common.listSeparator'))}
                onPress={() => router.push({ pathname: '/client/photo', params: { id: p.id } })}
                style={({ pressed }) => ({ width: '31%', opacity: pressed ? 0.7 : 1, gap: space.xs })}>
                <PhotoView photo={p} label={named(p.takenOn)} />
                <T variant="caption" tone="label2" align="center">{date(p.takenOn, 'short')}</T>
                {p.state !== 'stored' ? <T variant="caption2" tone={p.state === 'failed' ? 'red' : 'orange'} weight="600" align="center">{t(`photos.${p.state}`)}</T> : null}
              </Pressable>
            ))}
          </HStack>
        </Section>
      ) : null}
      <Spacer />
    </Body>
  );
}
