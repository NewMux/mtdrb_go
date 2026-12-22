/**
 * What is waiting, and what went wrong.
 *
 * The screen exists because an outbox that silently parks a refused operation
 * is worse than no outbox at all: the trainer marked a session completed,
 * believes the credit burned, and nothing ever tells them otherwise. Refusals
 * are shown here in plain words, with the choice of sending again or letting
 * it go.
 */

import React, { useCallback, useState } from 'react';
import { View } from 'react-native';

import * as outbox from '@/sync/outbox';
import type { OutboxEntry } from '@/sync/outbox';
import { NetworkError } from '@/api/client';
import { describeError, describeRefusal } from '@/api/describe';
import { ErrorCode } from '@/api/types';
import { dropRefused } from '@/features/expenses';
import { dropRefusedRecurring } from '@/features/recurring';
import { discardPhoto, failedPhotos, retryPhoto, type FailedPhoto } from '@/features/photos';
import { useT, type I18n } from '@/i18n';
import { photoFiles } from '@/lib/photo-files';
import { DEMO, useApp } from '@/state/app';
import { useAttempt, useLoad } from '@/state/notice';
import {
  Banner, Body, Button, Card, EmptyState, HStack, IconBubble, Section, T, VStack,
} from '@/ui/components';
import { describe as describeSync } from '@/ui/sync-badge';
import { space } from '@/ui/theme';

export default function SyncScreen() {
  const { db, api, sync, syncNow, touch } = useApp();
  const attempt = useAttempt();
  const [failed, setFailed] = useState<OutboxEntry[]>([]);
  const [photos, setPhotos] = useState<FailedPhoto[]>([]);
  const [photoNote, setPhotoNote] = useState<string | null>(null);
  const i18n = useT();
  const { t, date, time, number } = i18n;
  const status = describeSync(sync, i18n);

  const load = useCallback(async () => {
    if (!db) return;
    setFailed(await outbox.needsAttention(db));
    setPhotos(await failedPhotos(db));
  }, [db]);

  useLoad(load, [load, sync.pending, sync.failed]);

  const retry = (entry: OutboxEntry) => attempt(async () => {
    if (!db) return;
    // Back to pending at the end of the line, so it cannot jump ahead of work
    // done since.
    await outbox.retry(db, entry.id);
    await load();
    touch();
    void syncNow();
  });

  const discard = (entry: OutboxEntry) => attempt(async () => {
    if (!db) return;
    await outbox.discard(db, entry.id);
    await dropRefused(db, entry);
    await dropRefusedRecurring(db, entry);
    await load();
    touch();
  });

  const afterPhoto = async (work: Promise<void>, send: boolean) => {
    setPhotoNote(null);
    try {
      await work;
    } catch (cause) {
      // Its picture reached storage, and taking it out of there needs a connection.
      setPhotoNote(cause instanceof NetworkError ? t('photos.needsSignal') : describeError(cause, i18n));
      return;
    }
    await attempt(load);
    touch();
    if (send) void syncNow();
  };

  return (
    <Body>
      <View style={{ paddingHorizontal: space.lg }}>
        <Card>
          <HStack gap={space.md}>
            <IconBubble icon={status.icon} hue={DEMO ? 'orange' : status.hue} size={48} />
            <VStack gap={2} style={{ flex: 1 }}>
              <T variant="headline">{DEMO ? t('outboxScreen.demo') : status.label}</T>
              <T variant="subhead" tone="label2">
                {sync.lastSyncAt ? t('outboxScreen.lastSynced', { time: time(new Date(sync.lastSyncAt)) }) : t('outboxScreen.notYet')}
              </T>
            </VStack>
          </HStack>
          <View style={{ height: space.lg }} />
          <HStack justify="space-between">
            <VStack gap={0}>
              <T variant="metricSmall">{number(sync.pending)}</T>
              <T variant="footnote" tone="label2">{t('outboxScreen.waiting')}</T>
            </VStack>
            <Button label={t('outboxScreen.syncNow')} icon="sync" variant="filled" size="medium" busy={sync.running} onPress={() => { void syncNow(); }} />
          </HStack>
        </Card>
      </View>

      {DEMO ? (
        <Banner
          style={{ marginHorizontal: space.lg, marginTop: space.lg }}
          tone="orange"
          title={t('outboxScreen.demoTitle')}
          message={t('outboxScreen.demoBody')}
        />
      ) : null}

      {sync.error ? (
        <Banner style={{ marginHorizontal: space.lg, marginTop: space.lg }} tone="red" message={sync.error} />
      ) : null}

      <Section title={t('outboxScreen.refused')} plain footer={failed.length || photos.length ? t('outboxScreen.refusedFooter') : undefined}>
        {failed.length === 0 && photos.length === 0 ? (
          <Card><EmptyState icon="checkCircle" hue="green" title={t('outboxScreen.nothingRefused')} message={t('outboxScreen.nothingRefusedBody')} /></Card>
        ) : (
          <VStack gap={space.md}>
            {failed.map((entry) => (
              <Card key={entry.id}>
                <T variant="headline">{describeOperation(entry, t)}</T>
                <T variant="subhead" tone="red" style={{ marginTop: 4 }}>{describeRefusal(entry.error_code, entry.error_message, i18n)}</T>
                <HStack gap={space.sm} style={{ marginTop: space.md }}>
                  <Button label={t('outboxScreen.tryAgain')} variant="tinted" size="medium" style={{ flex: 1 }} full onPress={() => { void retry(entry); }} />
                  <Button label={t('common.discard')} variant="destructive" size="medium" onPress={() => { void discard(entry); }} />
                </HStack>
              </Card>
            ))}
            {photoNote ? <Banner tone="red" message={photoNote} /> : null}
            {photos.map((p) => (
              <Card key={p.id}>
                <T variant="headline">{p.clientName
                  ? t('photos.failedNamed', { name: p.clientName, date: date(p.takenOn, 'short') })
                  : t('photos.failedUnnamed', { date: date(p.takenOn, 'short') })}</T>
                <T variant="subhead" tone="red" style={{ marginTop: 4 }}>{t(`photos.problems.${p.problem as 'refused'}`)}</T>
                <HStack gap={space.sm} style={{ marginTop: space.md }}>
                  <Button label={t('photos.retry')} variant="tinted" size="medium" style={{ flex: 1 }} full onPress={() => { void afterPhoto(retryPhoto(db!, p.id), true); }} />
                  <Button label={t('photos.discard')} variant="destructive" size="medium" onPress={() => { void afterPhoto(discardPhoto(db!, api, photoFiles, p.id), false); }} />
                </HStack>
              </Card>
            ))}
          </VStack>
        )}
      </Section>
    </Body>
  );
}

/** What the trainer did, in their words rather than the operation's. */
function describeOperation(entry: OutboxEntry, t: I18n['t']): string {
  const { data } = entry;
  const named = (key: 'title' | 'name' | 'label' | 'vendor' | 'signed_name') => ({ name: String(data[key] ?? '') });
  switch (entry.type) {
    case 'attendance.mark':
      if (entry.error_code === ErrorCode.InsufficientCredits) return t('outboxScreen.ops.attendanceNoCredits');
      return t(entry.error_code === ErrorCode.SessionCancelled ? 'outboxScreen.ops.attendanceCancelled' : 'outboxScreen.ops.attendance');
    case 'workout.start': return t('outboxScreen.ops.workoutStart');
    case 'workout.log_set': return t('outboxScreen.ops.logSet');
    case 'workout.delete_set': return t('outboxScreen.ops.deleteSet');
    case 'workout.swap_exercise': return t('outboxScreen.ops.swap');
    case 'workout.note_exercise': return t('outboxScreen.ops.noteExercise');
    case 'workout.complete': return t('outboxScreen.ops.workoutComplete');
    case 'payment.record':
      return t(entry.error_code === ErrorCode.Overpayment ? 'outboxScreen.ops.overpayment' : 'outboxScreen.ops.payment');
    case 'payment.reverse': return t('outboxScreen.ops.reversePayment');
    case 'expense.record':
      return data.vendor ? t('outboxScreen.ops.expenseAt', named('vendor')) : t('outboxScreen.ops.expense');
    case 'expense.void': return t('outboxScreen.ops.voidExpense');
    case 'client.create': return t('outboxScreen.ops.clientCreate');
    case 'client.update':
      return t(data.status === 'archived' ? 'outboxScreen.ops.clientArchive'
        : data.status === 'active' && Object.keys(data).length === 2 ? 'outboxScreen.ops.clientRestore'
        : 'outboxScreen.ops.clientUpdate');
    case 'biometrics.record': return t('outboxScreen.ops.measure');
    case 'biometrics.delete': return t('outboxScreen.ops.measureDelete');
    case 'goal.save': return t(data.deleted ? 'outboxScreen.ops.goalDelete' : 'outboxScreen.ops.goalSave', named('title'));
    case 'goal.status':
      return t(data.status === 'achieved' ? 'outboxScreen.ops.goalAchieved'
        : data.status === 'abandoned' ? 'outboxScreen.ops.goalAbandoned' : 'outboxScreen.ops.goalReopened');
    case 'note.save': return t('outboxScreen.ops.noteSave');
    case 'note.delete': return t('outboxScreen.ops.noteDelete');
    case 'injury.save': return t(data.deleted ? 'outboxScreen.ops.injuryDelete' : 'outboxScreen.ops.injurySave', named('title'));
    case 'injury.status':
      return t(data.status === 'resolved' ? 'outboxScreen.ops.injuryResolved'
        : data.status === 'recovering' ? 'outboxScreen.ops.injuryRecovering' : 'outboxScreen.ops.injuryActive');
    case 'parq.submit': return t('outboxScreen.ops.parq');
    case 'parq.clear': return t('outboxScreen.ops.clearance');
    case 'waiver.publish': return t('outboxScreen.ops.waiverPublish', named('title'));
    case 'waiver.sign':
      return entry.error_code === 'already_signed'
        ? t('outboxScreen.ops.waiverAlready') : t('outboxScreen.ops.waiverSign', named('signed_name'));
    case 'tag.save': return t(entry.error_code === 'tag_exists' ? 'outboxScreen.ops.tagTaken' : 'outboxScreen.ops.tagSave', named('name'));
    case 'tag.delete': return t('outboxScreen.ops.tagDelete');
    case 'client.set_tags': return t('outboxScreen.ops.clientTags');
    case 'session_type.save': return t('outboxScreen.ops.typeSave', named('name'));
    case 'session_type.archive': return t(data.archived ? 'outboxScreen.ops.typeArchive' : 'outboxScreen.ops.typeRestore');
    case 'payment_method.save': return t('outboxScreen.ops.methodSave', named('label'));
    case 'payment_method.archive': return t('outboxScreen.ops.methodArchive');
    case 'session.book': return t('outboxScreen.ops.book');
    case 'session.reschedule': return t('outboxScreen.ops.reschedule');
    case 'session.cancel': return t('outboxScreen.ops.cancel');
    case 'program.save':
      return t(entry.error_code === ErrorCode.StaleProgram ? 'outboxScreen.ops.programStale' : 'outboxScreen.ops.programSave', named('name'));
    case 'program.assign': return t('outboxScreen.ops.programAssign');
    case 'recurring_invoice.save': return t('outboxScreen.ops.recurringSave');
    case 'recurring_invoice.pause': return t(data.paused ? 'outboxScreen.ops.recurringPause' : 'outboxScreen.ops.recurringResume');
    case 'recurring_invoice.delete': return t('outboxScreen.ops.recurringDelete');
    default: return t('outboxScreen.ops.unknown');
  }
}
