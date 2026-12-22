/**
 * What is waiting, and what went wrong.
 *
 * The screen exists because an outbox that silently parks a refused operation
 * is worse than no outbox at all: the trainer marked a session completed,
 * believes the credit burned, and nothing ever tells them otherwise. Refusals
 * are shown here in plain words, with the choice of sending again or letting
 * it go.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import * as outbox from '@/sync/outbox';
import type { OutboxEntry } from '@/sync/outbox';
import { NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import { ErrorCode } from '@/api/types';
import { dropRefused } from '@/features/expenses';
import { discardPhoto, failedPhotos, retryPhoto, type FailedPhoto } from '@/features/photos';
import { useT } from '@/i18n';
import { photoFiles } from '@/lib/photo-files';
import { DEMO, useApp } from '@/state/app';
import {
  Banner, Body, Button, Card, EmptyState, HStack, IconBubble, Section, T, VStack,
} from '@/ui/components';
import { describe as describeSync } from '@/ui/sync-badge';
import { space } from '@/ui/theme';

export default function SyncScreen() {
  const { db, api, sync, syncNow, touch } = useApp();
  const [failed, setFailed] = useState<OutboxEntry[]>([]);
  const [photos, setPhotos] = useState<FailedPhoto[]>([]);
  const [photoNote, setPhotoNote] = useState<string | null>(null);
  const i18n = useT();
  const { t, date } = i18n;
  const status = describeSync(sync);

  const load = useCallback(async () => {
    if (!db) return;
    setFailed(await outbox.needsAttention(db));
    setPhotos(await failedPhotos(db));
  }, [db]);

  useEffect(() => { void load(); }, [load, sync.pending, sync.failed]);

  const retry = async (entry: OutboxEntry) => {
    if (!db) return;
    // Back to pending at the end of the line, so it cannot jump ahead of work
    // done since.
    await outbox.retry(db, entry.id);
    await load();
    touch();
    void syncNow();
  };

  const discard = async (entry: OutboxEntry) => {
    if (!db) return;
    await outbox.discard(db, entry.id);
    await dropRefused(db, entry);
    await load();
    touch();
  };

  const afterPhoto = async (work: Promise<void>, send: boolean) => {
    setPhotoNote(null);
    try {
      await work;
    } catch (cause) {
      // Its picture reached storage, and taking it out of there needs a connection.
      setPhotoNote(cause instanceof NetworkError ? t('photos.needsSignal') : describeError(cause, i18n));
      return;
    }
    await load();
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
              <T variant="headline">{DEMO ? 'Demo mode' : status.label}</T>
              <T variant="subhead" tone="label2">
                {sync.lastSyncAt ? `Last synced ${new Date(sync.lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Not synced on this device yet'}
              </T>
            </VStack>
          </HStack>
          <View style={{ height: space.lg }} />
          <HStack justify="space-between">
            <VStack gap={0}>
              <T variant="metricSmall">{sync.pending}</T>
              <T variant="footnote" tone="label2">waiting to send</T>
            </VStack>
            <Button label="Sync Now" icon="sync" variant="filled" size="medium" busy={sync.running} onPress={() => { void syncNow(); }} />
          </HStack>
        </Card>
      </View>

      {DEMO ? (
        <Banner
          style={{ marginHorizontal: space.lg, marginTop: space.lg }}
          tone="orange"
          title="No server behind this build"
          message="Everything you do is saved on this device and queued — but nothing can be sent, so credits are not burned, revenue is not recognised and invoices are not settled. That happens in the ledger, behind the API."
        />
      ) : null}

      {sync.error ? (
        <Banner style={{ marginHorizontal: space.lg, marginTop: space.lg }} tone="red" message={sync.error} />
      ) : null}

      <Section title="Refused" plain footer={failed.length || photos.length ? 'The server said no to these. Nothing else is held up behind them.' : undefined}>
        {failed.length === 0 && photos.length === 0 ? (
          <Card><EmptyState icon="checkCircle" hue="green" title="Nothing refused" message="Everything the server has seen, it accepted." /></Card>
        ) : (
          <VStack gap={space.md}>
            {failed.map((entry) => (
              <Card key={entry.id}>
                <T variant="headline">{describeOperation(entry)}</T>
                <T variant="subhead" tone="red" style={{ marginTop: 4 }}>{entry.error_message ?? 'The server refused this.'}</T>
                <HStack gap={space.sm} style={{ marginTop: space.md }}>
                  <Button label="Try Again" variant="tinted" size="medium" style={{ flex: 1 }} full onPress={() => { void retry(entry); }} />
                  <Button label="Discard" variant="destructive" size="medium" onPress={() => { void discard(entry); }} />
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
function describeOperation(entry: OutboxEntry): string {
  switch (entry.type) {
    case 'attendance.mark':
      if (entry.error_code === ErrorCode.InsufficientCredits) {
        return 'Marking a session attended — the client had no sessions left';
      }
      return entry.error_code === ErrorCode.SessionCancelled
        ? 'Marking a session — it had been cancelled'
        : 'Marking a session';
    case 'workout.start': return 'Starting a workout';
    case 'workout.log_set': return 'Logging a set';
    case 'workout.delete_set': return 'Deleting a set';
    case 'workout.swap_exercise': return 'Swapping an exercise';
    case 'workout.note_exercise': return 'Saving an exercise note';
    case 'workout.complete': return 'Finishing a workout';
    case 'payment.record':
      return entry.error_code === ErrorCode.Overpayment
        ? 'Recording a payment — it was more than the invoice owed'
        : 'Recording a payment';
    case 'payment.reverse': return 'Reversing a payment';
    case 'expense.record':
      return entry.data.vendor ? `Recording the expense at ${String(entry.data.vendor)}` : 'Recording an expense';
    case 'expense.void': return 'Voiding an expense';
    case 'client.create': return 'Adding a client';
    case 'client.update':
      return entry.data.status === 'archived' ? 'Archiving a client'
        : entry.data.status === 'active' && Object.keys(entry.data).length === 2 ? 'Bringing a client back'
        : 'Updating a client';
    case 'biometrics.record': return 'Recording a measurement';
    case 'biometrics.delete': return 'Deleting a measurement';
    case 'goal.save':
      return entry.data.deleted
        ? `Deleting the goal "${String(entry.data.title ?? '')}"`
        : `Saving the goal "${String(entry.data.title ?? '')}"`;
    case 'goal.status':
      return entry.data.status === 'achieved' ? 'Marking a goal achieved'
        : entry.data.status === 'abandoned' ? 'Abandoning a goal' : 'Reopening a goal';
    case 'note.save': return 'Saving a coach note';
    case 'note.delete': return 'Deleting a coach note';
    case 'injury.save':
      return entry.data.deleted
        ? `Deleting the injury "${String(entry.data.title ?? '')}"`
        : `Saving the injury "${String(entry.data.title ?? '')}"`;
    case 'injury.status':
      return entry.data.status === 'resolved' ? 'Marking an injury resolved'
        : entry.data.status === 'recovering' ? 'Marking an injury recovering' : 'Marking an injury active again';
    case 'parq.submit': return 'Recording a PAR-Q';
    case 'parq.clear': return 'Recording medical clearance';
    case 'waiver.publish': return `Publishing the waiver "${String(entry.data.title ?? '')}"`;
    case 'waiver.sign':
      return entry.error_code === 'already_signed'
        ? 'Signing a waiver — they had already signed it'
        : `Signing the waiver as ${String(entry.data.signed_name ?? '')}`;
    case 'tag.save':
      return entry.error_code === 'tag_exists'
        ? `Saving the tag "${String(entry.data.name ?? '')}" — that name is taken`
        : `Saving the tag "${String(entry.data.name ?? '')}"`;
    case 'tag.delete': return 'Deleting a tag';
    case 'client.set_tags': return 'Changing a client\'s tags';
    case 'session_type.save': return `Saving the session type "${String(entry.data.name ?? '')}"`;
    case 'session_type.archive':
      return entry.data.archived ? 'Taking a session type off the booking screen' : 'Offering a session type again';
    case 'payment_method.save': return `Saving the payment details "${String(entry.data.label ?? '')}"`;
    case 'payment_method.archive': return 'Removing a way to pay';
    case 'session.book': return 'Booking a session — the slot may clash with another';
    case 'session.reschedule': return 'Moving a session';
    case 'session.cancel': return 'Cancelling a session';
    case 'program.save':
      return entry.error_code === ErrorCode.StaleProgram
        ? `Saving the program "${String(entry.data.name ?? '')}" — sync first to load its weeks`
        : `Saving the program "${String(entry.data.name ?? '')}"`;
    case 'program.assign': return 'Assigning a program';
    default: return 'A change';
  }
}
