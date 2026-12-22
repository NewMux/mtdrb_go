/**
 * The client signs the practice's waiver, from their profile.
 *
 * The text shown is the practice's current waiver as synced to this device,
 * and the server copies that same text onto the signature, so what they
 * agreed to cannot move. A practice with no waiver yet starts from a template
 * the trainer edits; it is published as it is first signed.
 */

import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { describeError } from '@/api/describe';
import { activeWaiver, hasSigned, publishWaiver, signWaiver } from '@/features/intake';
import { clientDetail } from '@/features/queries';
import { useT } from '@/i18n';
import { useApp } from '@/state/app';
import { useAttempt } from '@/state/notice';
import { Banner, Body, Button, Spacer, T } from '@/ui/components';
import { WaiverForm, waiverReady, type WaiverDraft } from '@/ui/intake';
import { space } from '@/ui/theme';

export default function WaiverScreen() {
  const { client } = useLocalSearchParams<{ client: string }>();
  const { db, touch, syncNow } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const router = useRouter();
  const [draft, setDraft] = useState<WaiverDraft | null>(null);
  const attempt = useAttempt();
  const [signed, setSigned] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!db || !client) return;
    void attempt(async () => {
      const [w, c] = await Promise.all([activeWaiver(db), clientDetail(db, client)]);
      if (w && c && await hasSigned(db, client, w.id)) setSigned(c.fullName);
      setDraft({
        waiverId: w?.id ?? null, title: w?.title ?? t('intake.waiver.defaultTitle'),
        body: w?.body ?? t('intake.waiver.defaultBody'), version: w?.version ?? null,
        agreed: false, signedName: c?.fullName ?? '', strokes: [],
      });
    });
  }, [db, client, t, attempt]);

  const sign = async () => {
    if (!db || !client || !draft) return;
    setBusy(true);
    try {
      const waiverId = draft.waiverId ?? await publishWaiver(db, draft.title, draft.body);
      await signWaiver(db, { clientId: client, waiverId, signedName: draft.signedName, strokes: draft.strokes });
      touch();
      void syncNow();
      router.back();
    } catch (cause) {
      setError(describeError(cause, i18n));
    } finally {
      setBusy(false);
    }
  };

  if (!draft) return <Body><Spacer /></Body>;

  return (
    <Body keyboard>
      <T variant="subhead" tone="label2" style={{ marginHorizontal: space.xl }}>{t('intake.steps.waiver.body')}</T>
      {signed ? <Banner style={{ marginHorizontal: space.lg, marginTop: space.lg }} tone="green" icon="checkCircle" message={t('intake.waiver.alreadySigned', { name: signed })} /> : null}
      {error ? <Banner message={error} tone="red" style={{ marginHorizontal: space.lg, marginTop: space.lg }} /> : null}
      <WaiverForm draft={draft} onChange={setDraft} />
      <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>
        <Button label={t('intake.waiver.sign')} variant="filled" full busy={busy} disabled={!waiverReady(draft) || !!signed} onPress={() => { void sign(); }} />
      </View>
      <Spacer />
    </Body>
  );
}
