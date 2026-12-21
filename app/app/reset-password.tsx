/**
 * Choosing a new password, from the link in a reset email.
 *
 * Reachable signed out: the person here cannot sign in, which is the point.
 * The link carries its token in the query string; the server decides whether
 * it is still good, and says so in words if not.
 */

import React, { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { describeError } from '@/api/describe';
import { MIN_PASSWORD, passwordStrength } from '@/features/onboarding';
import { useT } from '@/i18n';
import { useApp } from '@/state/app';
import { AuthPage } from '@/ui/auth-page';
import { Banner, Button, Field, Spacer, VStack } from '@/ui/components';
import { space } from '@/ui/theme';

export default function ResetPasswordScreen() {
  const { api, account, signOut } = useApp();
  const router = useRouter();
  const i18n = useT();
  const { t } = i18n;
  const { token } = useLocalSearchParams<{ token?: string }>();

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const mismatch = confirm !== '' && confirm !== password;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.resetPassword(String(token ?? ''), password);
      // Every session has just ended, this browser's too if it had one.
      // Nothing is dropped: work not yet sent goes once they sign back in.
      if (account) await signOut({ keepUnsent: true });
      setDone(true);
    } catch (cause) {
      setError(describeError(cause, i18n));
    } finally {
      setBusy(false);
    }
  };

  const toSignIn = <Button label={t('resetPassword.toSignIn')} variant={done ? 'filled' : 'plain'} full onPress={() => router.replace('/sign-in')} />;
  return (
    <AuthPage icon="lock" title={t('resetPassword.title')} intro={t('resetPassword.intro')} error={error}>
      {!token && !done ? <Banner tone="orange" message={t('resetPassword.missingToken')} /> : null}
      {done ? <Banner tone="green" message={t('resetPassword.done')} /> : null}
      {token && !done ? (
        <>
          <VStack gap={space.md}>
            <Field label={t('resetPassword.newPassword')} value={password} onChangeText={setPassword} secure autoCapitalize="none" hint={t(`profile.strength.${passwordStrength(password)}`)} />
            <Field label={t('resetPassword.confirm')} value={confirm} onChangeText={setConfirm} secure autoCapitalize="none" hint={mismatch ? t('resetPassword.mismatch') : undefined} />
          </VStack>
          <Spacer size={space.xl} />
          <Button label={t('resetPassword.save')} variant="filled" full busy={busy} disabled={password.length < MIN_PASSWORD || confirm !== password} onPress={() => { void save(); }} />
        </>
      ) : null}
      <Spacer size={space.sm} />
      {toSignIn}
    </AuthPage>
  );
}
