/**
 * Sign in.
 *
 * Starting a practice has its own screens now (sign-up.tsx, then the set-up
 * wizard); this one is only for a trainer who already has an account. It
 * needs the network to do anything, and says so.
 */

import React, { useState } from 'react';
import { useRouter } from 'expo-router';

import { ApiError } from '@/api/client';
import { describeError } from '@/api/describe';
import { ErrorCode } from '@/api/types';
import { UnsentWorkError } from '@/db/owner';
import { useT } from '@/i18n';
import { useApp } from '@/state/app';
import { AuthPage } from '@/ui/auth-page';
import { Button, Field, Spacer, T, VStack } from '@/ui/components';
import { ActionSheet } from '@/ui/sheet';
import { latinDigits } from '@/ui/format';
import { space } from '@/ui/theme';

export default function SignInScreen() {
  const { signIn, verifyMfa } = useApp();
  const router = useRouter();
  const i18n = useT();
  const { t } = i18n;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set when this device holds another practice's unsent work: the trainer
  // decides whether to drop it before anything is signed in.
  const [unsent, setUnsent] = useState<UnsentWorkError | null>(null);

  // Set when the password was right and two-step is on: the server's token
  // for the second half, sent back with the code.
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  // Agreeing to drop the other practice's work happens between the password
  // and the code when two-step is on, so the code has to carry it: without
  // this the question came back after every code and nobody got in.
  const [agreed, setAgreed] = useState(false);

  const submit = async (discardUnsent = agreed) => {
    setBusy(true);
    setError(null);
    try {
      if (mfaToken) await verifyMfa(mfaToken, latinDigits(code).trim(), { discardUnsent });
      else await signIn(email.trim(), password, { discardUnsent });
    } catch (cause) {
      if (cause instanceof UnsentWorkError) {
        setUnsent(cause);
        // The code has been used; a second try starts from the password.
        setMfaToken(null);
        setCode('');
      } else if (cause instanceof ApiError && cause.code === ErrorCode.MfaRequired) {
        setMfaToken(String(cause.meta?.mfa_token ?? ''));
        setCode('');
      } else setError(describeError(cause, i18n, 'signIn.noConnection'));
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = email.trim() !== '' && password !== '';

  return (
    <>
      <AuthPage
        icon="heartPulse"
        title={mfaToken ? t('signIn.mfaTitle') : t('signIn.brand')}
        intro={mfaToken ? t('signIn.mfaBody') : t('signIn.signInIntro')}
        error={error}
      >
        {mfaToken ? (
          <>
            {/* Letters allowed: a recovery code goes in the same box. */}
            <Field label={t('signIn.code')} value={code} onChangeText={setCode} autoCapitalize="none" keyboardType="numbers-and-punctuation" autoFocus hint={t('signIn.mfaHint')} />
            <Spacer size={space.xl} />
            <Button label={t('signIn.verify')} variant="filled" full busy={busy} disabled={code.trim().length < 6} onPress={() => { void submit(); }} />
            <Spacer size={space.sm} />
            <Button label={t('signIn.back')} variant="plain" full onPress={() => { setMfaToken(null); setAgreed(false); setError(null); }} />
          </>
        ) : (
          <>
            <VStack gap={space.md}>
              <Field
                label={t('signIn.email')}
                value={email}
                onChangeText={(v) => { setEmail(v); setAgreed(false); }}
                keyboardType="email-address"
                autoCapitalize="none"
                placeholder={t('signIn.emailPlaceholder')}
              />
              <Field label={t('signIn.password')} value={password} onChangeText={setPassword} secure autoCapitalize="none" />
            </VStack>
            <Spacer size={space.xl} />
            <Button label={t('signIn.signIn')} variant="filled" full onPress={() => { void submit(); }} disabled={!canSubmit} busy={busy} />
            <Spacer size={space.sm} />
            <Button label={t('signIn.forgot')} variant="plain" full
              onPress={() => router.push({ pathname: '/forgot-password', params: email.trim() ? { email: email.trim() } : {} })} />
            <Button label={t('signIn.startNew')} variant="plain" full onPress={() => router.replace('/sign-up')} />
            <T variant="footnote" tone="label2" align="center" style={{ marginTop: space.xl }}>
              {t('signIn.needsConnection')}
            </T>
          </>
        )}
      </AuthPage>

      <ActionSheet
        visible={unsent !== null}
        title={t('signIn.otherPracticeTitle')}
        message={unsent ? t('signIn.otherPracticeBody', {
          count: unsent.count,
          email: unsent.previousEmail ?? t('signIn.previousAccount'),
        }) : undefined}
        actions={[
          {
            label: t('signIn.discardAndContinue'),
            icon: 'trash',
            destructive: true,
            onPress: () => { setUnsent(null); setAgreed(true); void submit(true); },
          },
          {
            label: t('signIn.keepChanges'),
            onPress: () => setUnsent(null),
          },
        ]}
        onClose={() => setUnsent(null)}
      />
    </>
  );
}
