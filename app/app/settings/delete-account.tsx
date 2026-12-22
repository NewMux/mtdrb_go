/**
 * Deleting the account, from inside the app, as the App Store requires.
 *
 * It says what goes and when before it asks for anything, then takes the
 * password and one last yes. The server signs everyone out at once and purges
 * after its grace period; this device forgets the practice straight away.
 */

import React, { useState } from 'react';
import { View } from 'react-native';

import { describeError } from '@/api/describe';
import { unsentCount } from '@/db/owner';
import { useT } from '@/i18n';
import { DEMO, useApp, useQuery } from '@/state/app';
import { Banner, Body, Button, Card, FieldRow, IconBubble, Section, T, VStack } from '@/ui/components';
import { ActionSheet } from '@/ui/sheet';
import { space } from '@/ui/theme';

/** The server's grace period before a deleted practice is purged (internal/jobs). */
const PURGE_DAYS = 30;

export default function DeleteAccountScreen() {
  const { account, deleteAccount } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const owner = account?.role === 'owner' || DEMO;
  const unsent = useQuery((db) => unsentCount(db), []).data ?? 0;

  const [password, setPassword] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      // The gate shows the welcome pages once the account is gone.
      await deleteAccount(password);
    } catch (cause) {
      setError(describeError(cause, i18n));
      setBusy(false);
    }
  };

  return (
    <>
      <Body keyboard>
        <View style={{ paddingHorizontal: space.lg, gap: space.md }}>
          <Card>
            <VStack gap={space.md}>
              <IconBubble icon="trash" hue="red" size={48} />
              <T variant="body">{owner ? t('security.deleteOwnerBody', { days: PURGE_DAYS }) : t('security.deleteMemberBody')}</T>
            </VStack>
          </Card>
          {DEMO ? <Banner tone="gray" message={t('settings.demoNote')} /> : unsent > 0 ? <Banner tone="orange" message={t('security.deleteUnsent', { count: unsent })} /> : null}
        </View>
        <Section>
          <FieldRow first label={t('security.deletePassword')} value={password} onChangeText={setPassword} secure autoCapitalize="none" />
        </Section>
        <View style={{ paddingHorizontal: space.lg, marginTop: space.lg, gap: space.md }}>
          {error ? <Banner tone="red" message={error} /> : null}
          <Button label={t('security.deleteButton')} variant="destructive" full busy={busy} disabled={DEMO || password === ''} onPress={() => setConfirming(true)} />
        </View>
      </Body>
      <ActionSheet
        visible={confirming}
        title={t('security.deleteConfirmTitle')}
        message={owner ? t('security.deleteConfirmOwner', { days: PURGE_DAYS }) : t('security.deleteConfirmMember')}
        onClose={() => setConfirming(false)}
        actions={[{ label: t('security.deleteConfirm'), icon: 'trash', destructive: true, onPress: () => { void remove(); } }]}
      />
    </>
  );
}
