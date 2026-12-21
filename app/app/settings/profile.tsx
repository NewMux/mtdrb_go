/**
 * The trainer's own name, email and password.
 *
 * The one part of Settings that cannot wait for signal: the email and the
 * password are how the server knows who this is.
 */

import React, { useEffect, useState } from 'react';
import { View } from 'react-native';

import type { Profile } from '@/api/account';
import { describeError } from '@/api/describe';
import { MIN_PASSWORD, passwordStrength } from '@/features/onboarding';
import { useT } from '@/i18n';
import { DEMO, useApp, useRemote } from '@/state/app';
import { Banner, Body, Button, FieldRow, Section, T, tap } from '@/ui/components';
import { space } from '@/ui/theme';

interface Note { tone: 'red' | 'green'; message: string }

export default function ProfileScreen() {
  const { api, account, updateAccount } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const profile = useRemote((client) => client.get<Profile>('/v1/session/profile'), null);

  const [name, setName] = useState(account?.display_name ?? '');
  const [email, setEmail] = useState(account?.email ?? '');
  const [emailPassword, setEmailPassword] = useState('');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState<'profile' | 'password' | null>(null);
  const [profileNote, setProfileNote] = useState<Note | null>(null);
  const [passwordNote, setPasswordNote] = useState<Note | null>(null);

  // Changed on another device since this one signed in: show what is true.
  const remote = profile.data;
  useEffect(() => {
    if (!remote) return;
    setName(remote.display_name);
    setEmail(remote.email);
  }, [remote]);

  const wasName = remote?.display_name ?? account?.display_name ?? '';
  const wasEmail = remote?.email ?? account?.email ?? '';
  const emailChanged = email.trim().toLowerCase() !== wasEmail.toLowerCase();
  const nameChanged = name.trim() !== wasName;
  const profileOk = name.trim() !== '' && /^\S+@\S+\.\S+$/.test(email.trim())
    && (nameChanged || emailChanged) && (!emailChanged || emailPassword !== '');

  const saveProfile = async () => {
    setBusy('profile');
    setProfileNote(null);
    try {
      const saved = await api.patch<Profile>('/v1/session/profile', {
        ...(nameChanged ? { display_name: name.trim() } : {}),
        ...(emailChanged ? { email: email.trim(), current_password: emailPassword } : {}),
      });
      await updateAccount({ display_name: saved.display_name, email: saved.email });
      setEmailPassword('');
      tap('success');
      setProfileNote({ tone: 'green', message: t('settings.savedNote') });
      profile.reload();
    } catch (cause) {
      setProfileNote({ tone: 'red', message: describeError(cause, i18n) });
    } finally {
      setBusy(null);
    }
  };

  const strength = passwordStrength(next);
  const mismatch = again !== '' && again !== next;
  const passwordOk = current !== '' && next.length >= MIN_PASSWORD && again === next;

  const savePassword = async () => {
    setBusy('password');
    setPasswordNote(null);
    try {
      await api.post('/v1/session/password', { current_password: current, new_password: next });
      setCurrent('');
      setNext('');
      setAgain('');
      tap('success');
      setPasswordNote({ tone: 'green', message: t('profile.passwordChanged') });
      profile.reload();
    } catch (cause) {
      setPasswordNote({ tone: 'red', message: describeError(cause, i18n) });
    } finally {
      setBusy(null);
    }
  };

  const banner = (note: Note | null) => (note ? <Banner tone={note.tone} message={note.message} /> : null);
  return (
    <Body keyboard>
      {DEMO ? <Banner tone="gray" message={t('profile.demoNote')} style={{ marginHorizontal: space.lg }} /> : null}
      {profile.offline ? <Banner tone="gray" icon="offline" message={t('errors.offline')} style={{ marginHorizontal: space.lg }} /> : null}

      <Section footer={emailChanged ? t('profile.emailNeedsPassword') : undefined}>
        <FieldRow first label={t('profile.name')} value={name} onChangeText={setName} autoCapitalize="words" />
        <FieldRow label={t('profile.email')} compact value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" />
        {emailChanged ? <FieldRow label={t('profile.currentPassword')} value={emailPassword} onChangeText={setEmailPassword} secure autoCapitalize="none" /> : null}
      </Section>
      <View style={{ paddingHorizontal: space.lg, marginTop: space.lg, gap: space.md }}>
        {banner(profileNote)}
        <Button label={t('profile.save')} variant="filled" full busy={busy === 'profile'} disabled={DEMO || !profileOk || busy !== null} onPress={() => { void saveProfile(); }} />
      </View>

      <Section title={t('profile.passwordTitle')} footer={t('profile.passwordBody')}>
        <FieldRow first label={t('profile.currentPassword')} value={current} onChangeText={setCurrent} secure autoCapitalize="none" />
        <FieldRow label={t('profile.newPassword')} value={next} onChangeText={setNext} secure autoCapitalize="none" />
        <FieldRow label={t('profile.confirmPassword')} value={again} onChangeText={setAgain} secure autoCapitalize="none" />
      </Section>
      <View style={{ paddingHorizontal: space.lg, marginTop: space.md, gap: space.md }}>
        {next !== '' ? (
          <T variant="footnote" tone={mismatch || strength === 'short' ? 'red' : strength === 'weak' ? 'orange' : 'green'} style={{ paddingHorizontal: space.md }}>
            {mismatch ? t('profile.mismatch') : t(`profile.strength.${strength}`)}
          </T>
        ) : null}
        {banner(passwordNote)}
        <Button label={t('profile.changePasswordAction')} variant="filled" full busy={busy === 'password'} disabled={DEMO || !passwordOk || busy !== null} onPress={() => { void savePassword(); }} />
        {remote?.password_changed_at ? (
          <T variant="footnote" tone="label2" align="center">{t('profile.lastChanged', { date: i18n.date(remote.password_changed_at) })}</T>
        ) : null}
      </View>
    </Body>
  );
}
