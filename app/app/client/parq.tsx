/**
 * Recording a client's PAR-Q from their profile, so "No PAR-Q" can be
 * cleared without going back through intake. A new questionnaire is added,
 * never edited: the answers given on a day are what they were (a later one
 * simply becomes the latest).
 */

import React, { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { describeError } from '@/api/describe';
import { clearParq, parqComplete, submitParq, type ParqAnswers } from '@/features/intake';
import { useT } from '@/i18n';
import { useApp } from '@/state/app';
import { Banner, Body, Button, Spacer, T } from '@/ui/components';
import { ParqForm } from '@/ui/intake';
import { space } from '@/ui/theme';

export default function ParqScreen() {
  const { client } = useLocalSearchParams<{ client: string }>();
  const { db, touch, syncNow } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const router = useRouter();
  const [answers, setAnswers] = useState<ParqAnswers>({});
  const [cleared, setCleared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!db || !client) return;
    setBusy(true);
    try {
      const id = await submitParq(db, client, answers);
      if (cleared) await clearParq(db, { id, clientId: client });
      touch();
      void syncNow();
      router.back();
    } catch (cause) {
      setError(describeError(cause, i18n));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Body>
      <T variant="subhead" tone="label2" style={{ marginHorizontal: space.xl }}>{t('intake.steps.health.body')}</T>
      {error ? <Banner message={error} tone="red" style={{ marginHorizontal: space.lg, marginTop: space.lg }} /> : null}
      <ParqForm answers={answers} onChange={setAnswers} cleared={cleared} onCleared={setCleared} />
      <View style={{ paddingHorizontal: space.lg, marginTop: space.xl }}>
        <Button label={t('intake.parq.save')} variant="filled" full busy={busy} disabled={!parqComplete(answers)} onPress={() => { void save(); }} />
      </View>
      <Spacer />
    </Body>
  );
}
