/**
 * Erasing a client who has asked for everything about them to be deleted.
 *
 * It says what goes, what stays and why, and what is still open with them,
 * before it asks for the name and one last yes. It needs a connection: the
 * server does it in one step, and only then can this screen say it is done.
 */

import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import { unsentCount } from '@/db/owner';
import { eraseClient, erasePreview, nameMatches, type Erasure, type ErasePreview } from '@/features/erasure';
import { sweepPhotoFiles } from '@/features/photos';
import { useT, type TKey } from '@/i18n';
import { photoFiles } from '@/lib/photo-files';
import { DEMO, useApp, useQuery } from '@/state/app';
import { Banner, Body, Button, Card, EmptyState, FieldRow, HStack, IconBubble, ListRow, Section, Spacer, T, tap, VStack } from '@/ui/components';
import { Icon } from '@/ui/icon';
import { useIsOwner } from '@/ui/settings';
import { ActionSheet } from '@/ui/sheet';
import { space, useTheme } from '@/ui/theme';

const REMOVED = ['contact', 'health', 'body', 'training', 'shared', 'words'] as const;
const KEPT = ['books', 'words'] as const;

export default function EraseClientScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useT();
  const owner = useIsOwner();
  const preview = useQuery((d) => erasePreview(d, id), [id]);
  // Held here: once it is done the client is gone and the query finds nothing.
  const [done, setDone] = useState<Erasure | null>(null);

  if (done) return <Done result={done} />;
  if (!owner) return <Body><EmptyState icon="lock" title={t('eraseClient.title')} message={t('eraseClient.ownerOnly')} /></Body>;
  if (!preview.data) return <Body><Spacer /></Body>;
  return <Ask id={id} preview={preview.data} onDone={setDone} />;
}

function Ask({ id, preview, onDone }: { id: string; preview: ErasePreview; onDone: (result: Erasure) => void }) {
  const { db, api, touch, syncNow } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const { c } = useTheme();
  const { name } = preview;
  const [typed, setTyped] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const erase = async () => {
    if (!db) return;
    setAsking(false);
    setBusy(true);
    setError(null);
    try {
      // What is still queued here first: a session marked an hour ago with no
      // signal is part of the books, and would be cancelled as never held.
      if (await unsentCount(db) > 0) {
        const report = await syncNow();
        if (report?.offline) throw new NetworkError('offline');
        if (await unsentCount(db) > 0) { setError(t('eraseClient.unsent')); return; }
      }
      const result = await eraseClient(db, api, id, name);
      await sweepPhotoFiles(db, photoFiles).catch(() => undefined);
      tap('success');
      onDone(result);
      touch();
      void syncNow();
    } catch (cause) {
      setError(cause instanceof NetworkError ? t('eraseClient.offline') : describeError(cause, i18n));
    } finally {
      setBusy(false);
    }
  };

  const list = (keys: readonly string[], group: 'removedItems' | 'keptItems', icon: 'closeCircle' | 'lock', color: string) => (
    <Card>
      <VStack gap={space.md}>
        {keys.map((key) => (
          <HStack key={key} gap={space.md} align="flex-start">
            <View style={{ paddingTop: 2 }}><Icon name={icon} size={18} color={color} /></View>
            <T variant="subhead" style={{ flex: 1 }}>{t(`eraseClient.${group}.${key}` as TKey)}</T>
          </HStack>
        ))}
      </VStack>
    </Card>
  );
  const warnings = [
    preview.openInvoices > 0 ? t('eraseClient.openInvoices', { count: preview.openInvoices }) : null,
    preview.unusedCredits > 0 ? t('eraseClient.unusedCredits', { count: preview.unusedCredits }) : null,
    preview.bookings > 0 ? t('eraseClient.bookings', { count: preview.bookings }) : null,
  ].filter((w): w is string => w !== null);

  return (
    <>
      <Body keyboard>
        <View style={{ paddingHorizontal: space.lg, gap: space.md }}>
          <Card>
            <VStack gap={space.md}>
              <IconBubble icon="trash" hue="red" size={48} />
              <T variant="body">{t('eraseClient.intro', { name })}</T>
            </VStack>
          </Card>
          {warnings.map((w) => <Banner key={w} tone="orange" message={w} />)}
        </View>
        <Section title={t('eraseClient.removed')} plain>{list(REMOVED, 'removedItems', 'closeCircle', c.red)}</Section>
        <Section title={t('eraseClient.kept')} plain>{list(KEPT, 'keptItems', 'lock', c.label2)}</Section>
        <Section>
          <FieldRow first label={t('eraseClient.confirm')} value={typed} onChangeText={setTyped} autoCapitalize="words" placeholder={name} />
        </Section>
        <View style={{ paddingHorizontal: space.lg, marginTop: space.lg, gap: space.md }}>
          {DEMO ? <Banner tone="gray" message={t('settings.demoNote')} /> : null}
          {error ? <Banner tone="red" message={error} /> : null}
          <Button label={t('eraseClient.button', { name })} variant="destructive" full busy={busy} disabled={DEMO || !nameMatches(typed, name)} onPress={() => setAsking(true)} />
        </View>
        <Spacer />
      </Body>
      <ActionSheet
        visible={asking}
        title={t('eraseClient.sheetTitle', { name })}
        message={t('eraseClient.sheetBody')}
        onClose={() => setAsking(false)}
        actions={[{ label: t('eraseClient.button', { name }), icon: 'trash', destructive: true, onPress: () => { void erase(); } }]}
      />
    </>
  );
}

function Done({ result: { removed, kept } }: { result: Erasure }) {
  const { t } = useT();
  const router = useRouter();
  const count = (n: number, key: string) => ({ title: t(`eraseClient.counts.${key}` as TKey), n });
  const gone = [
    count(removed.files, 'files'), count(removed.measurements, 'measurements'), count(removed.workouts, 'workouts'),
    count(removed.goals, 'goals'), count(removed.notes + removed.injuries, 'notes'), count(removed.health_answers + removed.signatures, 'health'),
    count(removed.shared_pages, 'shared'), count(removed.draft_invoices, 'drafts'), count(removed.bookings, 'bookings'),
  ].filter((r) => r.n > 0);
  const stays = [
    count(kept.invoices, 'invoices'), count(kept.payments, 'payments'), count(kept.packages, 'packages'), count(kept.sessions, 'sessions'),
  ].filter((r) => r.n > 0);
  return (
    <Body>
      <Stack.Screen options={{ title: t('eraseClient.doneTitle') }} />
      <EmptyState icon="checkCircle" hue="green" title={t('eraseClient.doneTitle')} message={t('eraseClient.doneBody')} />
      {gone.length > 0 ? (
        <Section title={t('eraseClient.removed')}>
          {gone.map((r, i) => <ListRow key={r.title} first={i === 0} title={r.title} value={String(r.n)} accessory="none" />)}
        </Section>
      ) : null}
      {stays.length > 0 ? (
        <Section title={t('eraseClient.kept')}>
          {stays.map((r, i) => <ListRow key={r.title} first={i === 0} title={r.title} value={String(r.n)} accessory="none" />)}
        </Section>
      ) : null}
      <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>
        {/* Past the client's own page, which has nobody on it now. */}
        <Button label={t('eraseClient.done')} variant="filled" full onPress={() => router.dismissTo('/clients')} />
      </View>
      <Spacer />
    </Body>
  );
}
