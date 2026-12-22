/**
 * Starting a practice.
 *
 * Two short pages: who you are, then what your practice is called. That is all
 * the server needs to open the books; where the practice is, its VAT, hours,
 * prices and bank details come next in the set-up wizard, which works offline.
 * Creating the account is the one step that needs a connection, so this is
 * the only page that says so.
 *
 * The currency starts from the device's country and the time zone from its
 * clock (src/lib/locale); the wizard's first page lets the trainer correct
 * both before any money exists.
 */

import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError } from '@/api/client';
import { describeError, describeRefusal } from '@/api/describe';
import { ErrorCode } from '@/api/types';
import { UnsentWorkError } from '@/db/owner';
import { MIN_PASSWORD, passwordStrength } from '@/features/onboarding';
import { useT, type I18n } from '@/i18n';
import { defaultCurrency } from '@/lib/locale';
import { openOutside } from '@/lib/send-message';
import { useApp } from '@/state/app';
import { useAttempt } from '@/state/notice';
import { Banner, Button, Field, IconTile, ProgressBar, Spacer, T, VStack } from '@/ui/components';
import { ActionSheet } from '@/ui/sheet';
import { space, useTheme, type Hue } from '@/ui/theme';

type Stage = 'account' | 'practice';

const STRENGTH_HUE: Record<ReturnType<typeof passwordStrength>, Hue> = {
  short: 'red', weak: 'orange', fair: 'yellow', strong: 'green',
};
const STRENGTH_VALUE: Record<ReturnType<typeof passwordStrength>, number> = {
  short: 0.15, weak: 0.4, fair: 0.7, strong: 1,
};

export default function SignUpScreen() {
  const { api, signUp } = useApp();
  const i18n = useT();
  const attempt = useAttempt();
  const { t } = i18n;
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { c } = useTheme();

  const [stage, setStage] = useState<Stage>('account');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [practice, setPractice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsent, setUnsent] = useState<UnsentWorkError | null>(null);

  const strength = passwordStrength(password);
  const accountReady = name.trim() !== '' && /^\S+@\S+\.\S+$/.test(email.trim()) && password.length >= MIN_PASSWORD;

  const create = async (discardUnsent = false) => {
    setBusy(true);
    setError(null);
    try {
      await signUp({
        email: email.trim(),
        password,
        display_name: name.trim(),
        business_name: practice.trim() || name.trim(),
        currency: defaultCurrency(),
      }, { discardUnsent });
      // The root gate takes it from here: a new practice goes to set-up.
    } catch (cause) {
      if (cause instanceof UnsentWorkError) { setUnsent(cause); return; }
      const message = describe(cause, i18n);
      // An email already taken, or a password the server refused, is fixed
      // on the first page.
      if (cause instanceof ApiError && (cause.fields?.email || cause.fields?.password || cause.code === ErrorCode.EmailTaken)) {
        setStage('account');
      }
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={{
          padding: space.xl, paddingTop: insets.top + space.xxl, paddingBottom: insets.bottom + space.xl,
          flexGrow: 1, width: '100%', maxWidth: 460, alignSelf: 'center',
        }}
        keyboardShouldPersistTaps="handled"
      >
        <T variant="footnote" tone="label2" weight="600">
          {t('onboarding.stepOf', { n: stage === 'account' ? 1 : 2, total: 2 }).toUpperCase()}
        </T>
        <Spacer size={space.sm} />
        <ProgressBar value={stage === 'account' ? 0.5 : 1} />
        <Spacer size={space.xl} />

        <View style={{ alignItems: 'flex-start' }}>
          <IconTile icon={stage === 'account' ? 'person' : 'tag'} hue="tint" size={52} />
        </View>
        <Spacer size={space.lg} />
        <T variant="largeTitle">{stage === 'account' ? t('signUp.accountTitle') : t('signUp.practiceTitle')}</T>
        <T variant="body" tone="label2" style={{ marginTop: 6 }}>
          {stage === 'account' ? t('signUp.accountBody') : t('signUp.practiceBody')}
        </T>
        <Spacer size={space.xl} />

        {error ? <Banner message={error} tone="red" style={{ marginBottom: space.lg }} /> : null}

        {stage === 'account' ? (
          <VStack gap={space.md}>
            <Field label={t('signUp.name')} value={name} onChangeText={setName} autoCapitalize="words" autoFocus />
            <Field
              label={t('signIn.email')}
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoCapitalize="none"
              placeholder={t('signIn.emailPlaceholder')}
            />
            <View>
              <Field label={t('signIn.password')} value={password} onChangeText={setPassword} secure autoCapitalize="none" />
              <View style={{ marginTop: space.sm, marginHorizontal: 4 }}>
                <ProgressBar value={password ? STRENGTH_VALUE[strength] : 0} hue={STRENGTH_HUE[strength]} height={4} />
                <T variant="footnote" tone="label2" style={{ marginTop: 6 }}>
                  {password ? `${t(`signUp.strength.${strength}`)} · ` : ''}{t('signUp.passwordHint', { count: MIN_PASSWORD })}
                </T>
              </View>
            </View>
            <Spacer size={space.sm} />
            <Button
              label={t('onboarding.continue')}
              variant="filled"
              full
              disabled={!accountReady}
              onPress={() => { setError(null); setStage('practice'); }}
            />
            <Button label={t('signIn.haveAccount')} variant="plain" full onPress={() => router.replace('/sign-in')} />
          </VStack>
        ) : (
          <VStack gap={space.md}>
            <Field
              label={t('signUp.practiceName')}
              value={practice}
              onChangeText={setPractice}
              autoCapitalize="words"
              placeholder={t('signUp.practicePlaceholder', { name: name.trim().split(' ')[0] || '' })}
              hint={t('signIn.businessHint')}
              autoFocus
            />
            <Spacer size={space.sm} />
            <Button
              label={t('signUp.create')}
              variant="filled"
              full
              busy={busy}
              disabled={practice.trim() === ''}
              onPress={() => { void create(false); }}
            />
            <Button label={t('common.back')} variant="plain" full onPress={() => { setError(null); setStage('account'); }} />
            <Pressable accessibilityRole="link" onPress={() => { void attempt(() => openOutside(api.url('/legal/terms'))); }} style={{ minHeight: 44, justifyContent: 'center' }}>
              <T variant="footnote" tone="label2" align="center">
                {t('legal.agree')} <T variant="footnote" tone="tint">{t('legal.terms')}</T>
              </T>
            </Pressable>
            <Pressable accessibilityRole="link" onPress={() => { void attempt(() => openOutside(api.url('/legal/privacy'))); }} style={{ minHeight: 44, justifyContent: 'center' }}>
              <T variant="footnote" tone="tint" align="center">{t('legal.privacy')}</T>
            </Pressable>
          </VStack>
        )}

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
            onPress: () => { setUnsent(null); void create(true); },
          },
          { label: t('signIn.keepChanges'), onPress: () => setUnsent(null) },
        ]}
        onClose={() => setUnsent(null)}
      />
    </KeyboardAvoidingView>
  );
}

/** Turns the server's machine code into something a person can act on. */
function describe(cause: unknown, i18n: I18n): string {
  // One field at a time is on screen, so its own text is the clearer one.
  if (cause instanceof ApiError && cause.code === ErrorCode.Validation && cause.fields) {
    return describeRefusal(cause.code, Object.values(cause.fields)[0] ?? cause.message, i18n);
  }
  return describeError(cause, i18n, 'signIn.noConnection');
}
