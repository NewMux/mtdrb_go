/**
 * One session: who is in it, what happened, and moving or cancelling it.
 *
 * Outcomes are marked per attendee, because in a semi-private slot one client
 * can attend while another no-shows — each with their own credit and revenue
 * consequence on the server.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';

import { markAttendance } from '@/features/actions';
import { listClients } from '@/features/queries';
import { practiceProfile } from '@/features/settings';
import { cancelSession, clashes, rescheduleSession, sessionById } from '@/features/scheduling';
import { openOrStartWorkout } from '@/features/workflow';
import type { AttendanceStatus } from '@/api/types';
import { useT } from '@/i18n';
import { useApp, useQuery } from '@/state/app';
import { useAttempt } from '@/state/notice';
import {
  Avatar, Banner, Body, Button, Card, HStack, IconTile, ListRow, Section, Segmented, Spacer, T, Tag, tap, VStack,
} from '@/ui/components';
import { ActionSheet } from '@/ui/sheet';
import { clockTime, dateText, timeRange } from '@/ui/format';
import { space } from '@/ui/theme';
import { timeLabel, WhenPicker } from '@/ui/when-picker';

/** Four across one control, so the late cancel is the one-word "Late". */
const OUTCOMES = [
  { value: 'completed', key: 'outcomes.completed' },
  { value: 'no_show', key: 'outcomes.no_show' },
  { value: 'late_cancel', key: 'outcomes.late' },
  { value: 'early_cancel', key: 'outcomes.early_cancel' },
] as const;

export default function SessionScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { db, touch, syncNow } = useApp();
  const router = useRouter();
  const attempt = useAttempt();
  const [moving, setMoving] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [overdraft, setOverdraft] = useState<{ name: string; go: () => void } | null>(null);

  const { t } = useT();
  const session = useQuery((d) => sessionById(d, id), [id]);
  const policy = useQuery((d) => practiceProfile(d), []).data?.cancellationPolicy ?? '';
  const credits = useQuery((d) => listClients(d, '', { includeArchived: true }), []);
  useFocusEffect(useCallback(() => { session.reload(); credits.reload(); }, [session.reload, credits.reload]));

  const x = session.data;
  const start = x ? new Date(x.startsAt) : new Date();
  const [day, setDay] = useState(new Date(start.getFullYear(), start.getMonth(), start.getDate()));
  const [minutes, setMinutes] = useState(start.getHours() * 60 + start.getMinutes());
  const duration = x ? Math.round((new Date(x.endsAt).getTime() - new Date(x.startsAt).getTime()) / 60_000) || 60 : 60;
  const target = new Date(day); target.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  // The picker starts on the session's own slot once it has loaded.
  useEffect(() => {
    if (!x) return;
    const at = new Date(x.startsAt);
    setDay(new Date(at.getFullYear(), at.getMonth(), at.getDate()));
    setMinutes(at.getHours() * 60 + at.getMinutes());
  }, [x?.startsAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const conflicts = useQuery((d) => (moving ? clashes(d, target, duration, id) : Promise.resolve([])), [moving, target.getTime(), duration, id]);

  if (!x) return <Body><T variant="body" tone="label2" align="center">{session.loading ? t('common.loading') : t('session.missing')}</T></Body>;

  const balance = new Map((credits.data ?? []).map((c) => [c.id, c.creditsRemaining]));
  const cancelled = x.status === 'cancelled';

  const mark = (attendeeId: string, clientId: string, name: string, status: AttendanceStatus) => {
    if (!db) return;
    const go = (allowOverdraft: boolean) => attempt(async () => {
      await markAttendance(db, attendeeId, status, { allowOverdraft });
      tap(status === 'completed' ? 'success' : 'medium');
      touch(); session.reload(); void syncNow();
    });
    if (status !== 'completed' || (balance.get(clientId) ?? 0) > 0) void go(false);
    else setOverdraft({ name, go: () => { void go(true); } });
  };

  const move = () => attempt(async () => {
    if (!db) return;
    await rescheduleSession(db, x.id, target);
    tap('success');
    setMoving(false);
    touch(); session.reload(); void syncNow();
  });

  const train = (clientId: string, name: string) => attempt(async () => {
    if (!db) return;
    const w = await openOrStartWorkout(db, clientId, { sessionId: x.id });
    if (w.created) touch();
    router.push({ pathname: '/workout/[id]', params: { id: w.id, client: clientId, name } });
  });

  const cancel = () => attempt(async () => {
    if (!db) return;
    await cancelSession(db, x.id);
    tap('warning');
    touch(); void syncNow();
    router.back();
  });

  return (
    <Body keyboard>
      <View style={{ paddingHorizontal: space.lg }}>
        <Card>
          <HStack gap={space.md}>
            <IconTile icon="calendar" hue={cancelled ? 'gray' : 'tint'} size={44} />
            <VStack gap={2} style={{ flex: 1 }}>
              <T variant="title3" weight="700">{x.typeName}</T>
              <T variant="subhead" tone="label2">
                {dateText(start, { weekday: 'long', day: 'numeric', month: 'long' })}
              </T>
              <T variant="subhead" tone="label2">{timeRange(clockTime(x.startsAt), clockTime(x.endsAt))}{x.location ? ` · ${x.location}` : ''}</T>
            </VStack>
            {cancelled ? <Tag label={t('session.cancelled')} hue="gray" /> : null}
          </HStack>
        </Card>
      </View>

      <Section title={x.attendees.length === 1 ? t('session.client') : t('session.clients', { count: x.attendees.length })} plain>
        <VStack gap={space.md}>
          {x.attendees.map((a) => (
            <Card key={a.attendeeId}>
              <HStack gap={space.md}>
                <Avatar name={a.name} size={40} />
                <VStack gap={0} style={{ flex: 1 }}>
                  <T variant="headline">{a.name}</T>
                  <T variant="footnote" tone={(balance.get(a.clientId) ?? 0) <= 0 ? 'red' : 'label2'}>
                    {(balance.get(a.clientId) ?? 0) < 0
                      ? t('home.owed', { count: -balance.get(a.clientId)! })
                      : t('counts.sessionsLeft', { count: balance.get(a.clientId) ?? 0 })}
                  </T>
                </VStack>
                <Button label={t('session.train')} icon="play" size="small" variant="tinted" onPress={() => { void train(a.clientId, a.name); }} />
              </HStack>
              {!cancelled ? (
                <>
                  <Spacer size={space.md} />
                  <Segmented
                    options={OUTCOMES.map((o) => ({ value: o.value, label: t(o.key) }))}
                    value={(OUTCOMES.some((o) => o.value === a.status) ? a.status : '') as (typeof OUTCOMES)[number]['value']}
                    onChange={(v) => mark(a.attendeeId, a.clientId, a.name, v)}
                  />
                </>
              ) : null}
            </Card>
          ))}
          {x.attendees.length === 0 ? <Card><T variant="body" tone="label2">{t('session.empty')}</T></Card> : null}
        </VStack>
      </Section>

      {!cancelled ? (
        <>
          <Section title={t('session.move')} action={moving ? t('common.close') : t('session.changeTime')} onAction={() => setMoving(!moving)} plain>
            {moving ? (
              <VStack gap={space.md}>
                <WhenPicker day={day} minutes={minutes} onDay={setDay} onMinutes={setMinutes} />
                {(conflicts.data ?? []).length > 0 ? <Banner tone="orange" message={t('session.overlaps')} /> : null}
                <Button label={t('session.moveTo', { date: dateText(target, { weekday: 'short', day: 'numeric', month: 'short' }), time: timeLabel(minutes) })}
                  variant="filled" full onPress={() => { void move(); }} />
              </VStack>
            ) : (
              <Card><T variant="subhead" tone="label2">{t('session.moveHint')}</T></Card>
            )}
          </Section>

          {policy ? (
            <Section title={t('business.cancellation')} plain>
              <Card><T variant="subhead" tone="label2">{policy}</T></Card>
            </Section>
          ) : null}

          <Section footer={t('session.cancelFooter')}>
            <ListRow first title={t('session.cancel')} destructive accessory="none" onPress={() => setConfirmCancel(true)} />
          </Section>
        </>
      ) : null}

      <ActionSheet
        visible={confirmCancel}
        title={t('session.cancelTitle')}
        message={t('session.cancelBody')}
        onClose={() => setConfirmCancel(false)}
        actions={[{ label: t('session.cancel'), destructive: true, onPress: () => { void cancel(); } }]}
      />
      <ActionSheet
        visible={!!overdraft}
        title={overdraft ? t('home.noCredit', { name: overdraft.name }) : undefined}
        message={t('session.overdraftBody')}
        onClose={() => setOverdraft(null)}
        actions={overdraft ? [{ label: t('home.recordOverdraft'), icon: 'invoice', hue: 'orange', onPress: overdraft.go }] : []}
      />
    </Body>
  );
}
