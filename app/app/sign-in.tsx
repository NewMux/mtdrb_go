/**
 * Sign in, or start an account.
 *
 * The only screen in the app that needs the network to do anything, and the
 * only one that says so.
 */

import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError, NetworkError } from '@/api/client';
import { ErrorCode } from '@/api/types';
import { UnsentWorkError } from '@/db/owner';
import { useT } from '@/i18n';
import { defaultCurrency } from '@/lib/locale';
import { useApp } from '@/state/app';
import { Banner, Button, Field, IconTile, Spacer, T, VStack } from '@/ui/components';
import { ActionSheet } from '@/ui/sheet';
import { space, useTheme } from '@/ui/theme';

type Mode = 'sign-in' | 'sign-up';

export default function SignInScreen() {
  const { signIn, signUp } = useApp();
  const insets = useSafeAreaInsets();
  const { c } = useTheme();
  const { t } = useT();

  const [mode, setMode] = useState<Mode>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [businessName, setBusinessName] = useState('');
  // The device's country's currency (src/lib/locale): dinars on a phone in
  // Manama, not euros.
  const [currency, setCurrency] = useState(() => defaultCurrency());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set when this device holds another practice's unsent work: the trainer
  // decides whether to drop it before anything is signed in.
  const [unsent, setUnsent] = useState<UnsentWorkError | null>(null);

  const submit = async (discardUnsent = false) => {
    setBusy(true);
    setError(null);
    try {
      if (mode === 'sign-in') {
        await signIn(email.trim(), password, { discardUnsent });
      } else {
        await signUp({
          email: email.trim(),
          password,
          display_name: displayName.trim(),
          business_name: businessName.trim() || displayName.trim(),
          currency: currency.trim().toUpperCase() || defaultCurrency(),
        }, { discardUnsent });
      }
    } catch (cause) {
      if (cause instanceof UnsentWorkError) setUnsent(cause);
      else setError(describe(cause));
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = email.trim() !== '' && password !== ''
    && (mode === 'sign-in' || displayName.trim() !== '');

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: c.bg }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={{
          padding: space.xl,
          paddingTop: insets.top + space.xxl,
          paddingBottom: insets.bottom + space.xl,
          flexGrow: 1,
          justifyContent: 'center',
          width: '100%',
          maxWidth: 460,
          alignSelf: 'center',
        }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ alignItems: 'center', marginBottom: space.xl }}>
          <IconTile icon="heartPulse" hue="tint" size={72} />
          <Spacer size={space.lg} />
          <T variant="largeTitle" align="center">CoachPulse</T>
          <T variant="body" tone="label2" align="center" style={{ marginTop: 6 }}>
            {mode === 'sign-in'
              ? 'Sign in to your practice.'
              : 'Clients, programs, calendar and books — in one place.'}
          </T>
        </View>

        {error ? <Banner message={error} tone="red" style={{ marginBottom: space.lg }} /> : null}

        <VStack gap={space.md}>
          <Field
            label="Email"
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            placeholder="you@example.com"
          />
          <Field
            label="Password"
            value={password}
            onChangeText={setPassword}
            secure
            autoCapitalize="none"
          />

          {mode === 'sign-up' ? (
            <>
              <Field label="Your name" value={displayName} onChangeText={setDisplayName} autoCapitalize="words" />
              <Field
                label="Business name"
                value={businessName}
                onChangeText={setBusinessName}
                autoCapitalize="words"
                hint="Appears on the invoices your clients see."
              />
              <Field
                label="Currency"
                value={currency}
                onChangeText={setCurrency}
                autoCapitalize="none"
                hint="Three letters, e.g. BHD. Your books are kept in this currency, so choose it before you start."
              />
            </>
          ) : null}
        </VStack>

        <Spacer size={space.xl} />
        <Button
          label={mode === 'sign-in' ? 'Sign In' : 'Create Account'}
          variant="filled"
          full
          onPress={() => { void submit(false); }}
          disabled={!canSubmit}
          busy={busy}
        />
        <Spacer size={space.sm} />
        <Button
          label={mode === 'sign-in' ? 'Start a New Practice' : 'I Already Have an Account'}
          variant="plain"
          full
          onPress={() => { setMode(mode === 'sign-in' ? 'sign-up' : 'sign-in'); setError(null); }}
        />

        <T variant="footnote" tone="label2" align="center" style={{ marginTop: space.xl }}>
          Signing in needs a connection. Everything after it works offline.
        </T>
      </ScrollView>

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
            onPress: () => { setUnsent(null); void submit(true); },
          },
          {
            label: t('signIn.keepChanges'),
            onPress: () => setUnsent(null),
          },
        ]}
        onClose={() => setUnsent(null)}
      />
    </KeyboardAvoidingView>
  );
}

/** Turns the server's machine code into something a person can act on. */
function describe(cause: unknown): string {
  if (cause instanceof NetworkError) {
    return 'No connection. Signing in is the one thing that needs one.';
  }
  if (cause instanceof ApiError) {
    switch (cause.code) {
      case ErrorCode.InvalidCredentials:
        return 'That email and password do not match an account.';
      case ErrorCode.Validation: {
        const fields = cause.fields ? Object.values(cause.fields) : [];
        return fields[0] ?? cause.message;
      }
      default:
        return cause.message;
    }
  }
  return cause instanceof Error ? cause.message : 'Something went wrong.';
}
