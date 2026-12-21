/**
 * Sign in.
 *
 * Starting a practice has its own screens now (sign-up.tsx, then the set-up
 * wizard); this one is only for a trainer who already has an account. It
 * needs the network to do anything, and says so.
 */

import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError, NetworkError } from '@/api/client';
import { ErrorCode } from '@/api/types';
import { UnsentWorkError } from '@/db/owner';
import { useT } from '@/i18n';
import { useApp } from '@/state/app';
import { Banner, Button, Field, IconTile, Spacer, T, VStack } from '@/ui/components';
import { ActionSheet } from '@/ui/sheet';
import { space, useTheme } from '@/ui/theme';

export default function SignInScreen() {
  const { signIn } = useApp();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { c } = useTheme();
  const { t } = useT();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set when this device holds another practice's unsent work: the trainer
  // decides whether to drop it before anything is signed in.
  const [unsent, setUnsent] = useState<UnsentWorkError | null>(null);

  const submit = async (discardUnsent = false) => {
    setBusy(true);
    setError(null);
    try {
      await signIn(email.trim(), password, { discardUnsent });
    } catch (cause) {
      if (cause instanceof UnsentWorkError) setUnsent(cause);
      else setError(describe(cause, t));
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = email.trim() !== '' && password !== '';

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
          <T variant="largeTitle" align="center">{t('signIn.brand')}</T>
          <T variant="body" tone="label2" align="center" style={{ marginTop: 6 }}>{t('signIn.signInIntro')}</T>
        </View>

        {error ? <Banner message={error} tone="red" style={{ marginBottom: space.lg }} /> : null}

        <VStack gap={space.md}>
          <Field
            label={t('signIn.email')}
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            placeholder={t('signIn.emailPlaceholder')}
          />
          <Field
            label={t('signIn.password')}
            value={password}
            onChangeText={setPassword}
            secure
            autoCapitalize="none"
          />
        </VStack>

        <Spacer size={space.xl} />
        <Button
          label={t('signIn.signIn')}
          variant="filled"
          full
          onPress={() => { void submit(false); }}
          disabled={!canSubmit}
          busy={busy}
        />
        <Spacer size={space.sm} />
        <Button label={t('signIn.startNew')} variant="plain" full onPress={() => router.replace('/sign-up')} />

        <T variant="footnote" tone="label2" align="center" style={{ marginTop: space.xl }}>
          {t('signIn.needsConnection')}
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
function describe(cause: unknown, t: ReturnType<typeof useT>['t']): string {
  if (cause instanceof NetworkError) return t('signIn.noConnection');
  if (cause instanceof ApiError) {
    switch (cause.code) {
      case ErrorCode.InvalidCredentials:
        return t('signIn.badCredentials');
      case ErrorCode.Validation: {
        const fields = cause.fields ? Object.values(cause.fields) : [];
        return fields[0] ?? cause.message;
      }
      default:
        return cause.message;
    }
  }
  return cause instanceof Error ? cause.message : t('common.somethingWrong');
}
