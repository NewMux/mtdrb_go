/**
 * Asking for a reset link.
 *
 * The answer is the same whether or not the address has an account, so this
 * page cannot be used to find out who is a customer.
 */

import React, { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { describeError } from '@/api/describe';
import { useT } from '@/i18n';
import { useApp } from '@/state/app';
import { AuthPage } from '@/ui/auth-page';
import { Banner, Button, Field, Spacer } from '@/ui/components';
import { space } from '@/ui/theme';

export default function ForgotPasswordScreen() {
  const { api } = useApp();
  const router = useRouter();
  const i18n = useT();
  const { t } = i18n;
  // What was already typed on the sign-in page.
  const params = useLocalSearchParams<{ email?: string }>();
  const [email, setEmail] = useState(params.email ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.forgotPassword(email.trim());
      setSent(true);
    } catch (cause) {
      setError(describeError(cause, i18n));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthPage icon="lock" title={t('signIn.forgotTitle')} intro={t('signIn.forgotBody')} error={error}>
      {sent ? <Banner tone="green" message={t('signIn.forgotSent')} /> : (
        <>
          <Field label={t('signIn.email')} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" placeholder={t('signIn.emailPlaceholder')} />
          <Spacer size={space.xl} />
          <Button label={t('signIn.sendLink')} variant="filled" full busy={busy} disabled={!/^\S+@\S+\.\S+$/.test(email.trim())} onPress={() => { void send(); }} />
        </>
      )}
      <Spacer size={space.sm} />
      <Button label={t('signIn.back')} variant="plain" full onPress={() => router.replace('/sign-in')} />
    </AuthPage>
  );
}
