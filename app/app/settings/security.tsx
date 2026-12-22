/**
 * Two-step sign-in, and the devices signed in to the account.
 *
 * Two-step is switched on in two moves on purpose: the server hands over a
 * secret, and only a code read back from the trainer's authenticator app
 * turns it on. A botched scan therefore costs a retry, never a locked
 * account. The recovery codes are shown once, at that moment, with ways to
 * keep them; the server holds only their hashes.
 */

import React, { useState } from 'react';
import { Platform, Share, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';

import type { Device, MFASetup, Profile } from '@/api/account';
import { describeError } from '@/api/describe';
import { describeUserAgent } from '@/features/devices';
import { practiceProfile, saveSettings } from '@/features/settings';
import { useT, type I18n } from '@/i18n';
import { openOutside } from '@/lib/send-message';
import { DEMO, useApp, useQuery, useRemote } from '@/state/app';
import { useAttempt } from '@/state/notice';
import {
  Banner, Body, Button, Card, EmptyState, Field, HStack, ListRow, Section, Segmented, T, Tag, tap, VStack,
} from '@/ui/components';
import { latinDigits } from '@/ui/format';
import { QRCode } from '@/ui/qr';
import { useIsOwner } from '@/ui/settings';
import { ActionSheet } from '@/ui/sheet';
import { space } from '@/ui/theme';

const TIMEOUTS = ['7', '30', '90', '365'] as const;

export default function SecurityScreen() {
  const i18n = useT();
  const { t, date } = i18n;
  const { api, db, touch } = useApp();
  const attempt = useAttempt();
  const owner = useIsOwner();

  const profile = useRemote((client) => client.get<Profile>('/v1/session/profile'), null);
  const devices = useRemote((client) => client.get<{ devices: Device[] }>('/v1/session/devices'), null);
  const timeout = useQuery((d) => practiceProfile(d), []).data?.sessionTimeoutDays ?? null;

  const [setup, setSetup] = useState<MFASetup | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [leaving, setLeaving] = useState<Device | 'others' | null>(null);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(describeError(cause, i18n));
    } finally {
      setBusy(false);
    }
  };

  const begin = () => run(async () => {
    setSetup(await api.post<MFASetup>('/v1/session/mfa/setup', {}));
    setCode('');
  });
  const enable = () => run(async () => {
    const result = await api.post<{ recovery_codes: string[] }>('/v1/session/mfa/enable', { code: latinDigits(code).trim() });
    setSetup(null);
    setCopied(false);
    setRecovery(result.recovery_codes);
    tap('success');
    profile.reload();
  });
  const disable = () => run(async () => {
    await api.post('/v1/session/mfa/disable', { password });
    setDisabling(false);
    setPassword('');
    profile.reload();
  });
  const signOutDevice = (which: Device | 'others') => run(async () => {
    if (which === 'others') await api.post('/v1/session/devices/sign-out-others', {});
    else await api.delete(`/v1/session/devices/${which.id}`);
    devices.reload();
  });
  const setTimeoutDays = (days: number) => run(async () => {
    if (!db) return;
    const outcome = await saveSettings(db, DEMO ? null : api, { session_timeout_days: days });
    if (outcome.status === 'refused') setError(describeError(outcome.error, i18n));
    touch();
  });
  const copy = (text: string) => attempt(async () => {
    await Clipboard.setStringAsync(text);
    tap('success');
    setCopied(true);
  });

  const offline = profile.offline || devices.offline;
  const enabled = profile.data?.mfa_enabled ?? false;
  const list = devices.data?.devices ?? [];
  const others = list.filter((d) => !d.current);

  const twoStep = recovery ? (
    <Card>
      <VStack gap={space.md}>
        <T variant="headline">{t('security.recoveryTitle')}</T>
        <T variant="subhead" tone="label2">{t('security.recoveryBody')}</T>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: space.sm }}>
          {/* Codes are Latin whatever the language, and read left to right. */}
          {recovery.map((c) => <T key={c} selectable style={{ width: '50%', fontVariant: ['tabular-nums'], writingDirection: 'ltr' }}>{c}</T>)}
        </View>
        <HStack gap={space.sm}>
          <Button label={copied ? t('security.copied') : t('security.copyCodes')} icon={copied ? 'check' : 'copy'} size="medium" onPress={() => { void copy(recovery.join('\n')); }} />
          {Platform.OS !== 'web' ? <Button label={t('security.shareCodes')} icon="share" size="medium" onPress={() => { void attempt(() => Share.share({ message: recovery.join('\n') })); }} /> : null}
        </HStack>
        <Button label={t('security.savedCodes')} variant="filled" full onPress={() => { setRecovery(null); setCopied(false); }} />
      </VStack>
    </Card>
  ) : setup ? (
    <Card>
      <VStack gap={space.md}>
        <T variant="headline">{t('security.scanTitle')}</T>
        <T variant="subhead" tone="label2">{t('security.scanBody')}</T>
        <View style={{ alignItems: 'center' }}><QRCode value={setup.otpauth_uri} label={t('security.qrLabel')} size={200} /></View>
        {Platform.OS !== 'web' ? <Button label={t('security.openInApp')} icon="export" full onPress={() => { void attempt(() => openOutside(setup.otpauth_uri)); }} /> : null}
        <T variant="footnote" tone="label2">{t('security.secretLabel')}</T>
        <T selectable style={{ writingDirection: 'ltr', letterSpacing: 1 }}>{groupSecret(setup.secret)}</T>
        <Button label={copied ? t('security.copied') : t('security.copySecret')} icon={copied ? 'check' : 'copy'} size="medium" onPress={() => { void copy(setup.secret); }} />
        <Field onCard label={t('security.enterCode')} value={code} onChangeText={setCode} keyboardType="number-pad" autoCapitalize="none" />
        <Button label={t('security.confirm')} variant="filled" full busy={busy} disabled={code.trim().length < 6} onPress={() => { void enable(); }} />
        <Button label={t('common.cancel')} variant="plain" full onPress={() => { setSetup(null); setCopied(false); }} />
      </VStack>
    </Card>
  ) : disabling ? (
    <Card>
      <VStack gap={space.md}>
        <T variant="subhead" tone="label2">{t('security.turnOffBody')}</T>
        <Field onCard label={t('security.password')} value={password} onChangeText={setPassword} secure autoCapitalize="none" />
        <Button label={t('security.turnOff')} variant="destructive" full busy={busy} disabled={password === ''} onPress={() => { void disable(); }} />
        <Button label={t('common.cancel')} variant="plain" full onPress={() => { setDisabling(false); setPassword(''); }} />
      </VStack>
    </Card>
  ) : (
    <Card>
      <VStack gap={space.md}>
        <HStack justify="space-between">
          <T variant="headline">{t('security.twoStepTitle')}</T>
          {profile.data ? <Tag label={enabled ? t('security.on') : t('security.off')} hue={enabled ? 'green' : 'gray'} /> : null}
        </HStack>
        <T variant="subhead" tone="label2">{t('security.twoStepBody')}</T>
        {enabled
          ? <Button label={t('security.turnOff')} variant="gray" full onPress={() => setDisabling(true)} />
          : <Button label={t('security.setUp')} icon="shield" variant="filled" full busy={busy} disabled={!profile.data} onPress={() => { void begin(); }} />}
      </VStack>
    </Card>
  );

  return (
    <>
      <Body keyboard refreshing={profile.loading || devices.loading} onRefresh={() => { profile.reload(); devices.reload(); }}>
        <VStack gap={space.md} style={{ paddingHorizontal: space.lg }}>
          {DEMO ? <Banner tone="gray" message={t('security.demoNote')} /> : null}
          {offline ? <Banner tone="gray" icon="offline" message={t('errors.offline')} action={t('common.retry')} onAction={() => { profile.reload(); devices.reload(); }} /> : null}
          {error ? <Banner tone="red" message={error} /> : null}
          {!offline && (profile.error || devices.error) ? <Banner tone="red" message={describeError(profile.error ?? devices.error, i18n)} action={t('common.retry')} onAction={() => { profile.reload(); devices.reload(); }} /> : null}
        </VStack>

        <Section plain>{twoStep}</Section>

        {devices.data ? (
          <Section title={t('security.devicesTitle')} footer={others.length > 0 ? t('security.devicesBody') : t('security.noOthers')}>
            {list.length === 0 ? <EmptyState icon="shield" title={t('security.noOthers')} /> : null}
            {list.map((device, i) => (
              <ListRow
                key={device.id}
                first={i === 0}
                icon={describeUserAgent(device.user_agent)?.browser ? 'globe' : 'heartPulse'}
                hue={device.current ? 'green' : 'gray'}
                title={deviceName(device, i18n)}
                subtitle={device.current ? t('security.thisDevice') : t('security.lastSeen', { time: date(device.last_seen_at) })}
                accessory="none"
                trailing={device.current ? undefined : <Button label={t('security.signOutDevice')} size="small" variant="gray" disabled={busy} onPress={() => setLeaving(device)} />}
              />
            ))}
            {others.length > 0 ? <ListRow title={t('security.signOutOthers')} destructive accessory="none" onPress={() => setLeaving('others')} /> : null}
          </Section>
        ) : null}

        {timeout !== null && owner ? (
          <Section title={t('security.idle')} footer={t('security.timeout', { count: timeout })} plain>
            <Segmented
              options={TIMEOUTS.map((d) => ({ value: d, label: t('security.idleDays', { count: Number(d) }) }))}
              value={String(timeout) as (typeof TIMEOUTS)[number]}
              onChange={(d) => { void setTimeoutDays(Number(d)); }}
            />
          </Section>
        ) : null}
      </Body>

      <ActionSheet
        visible={leaving !== null}
        title={leaving === 'others' ? t('security.signOutOthersTitle') : t('security.signOutDeviceTitle')}
        message={leaving === 'others' ? t('security.signOutOthersBody') : t('security.signOutDeviceBody')}
        onClose={() => setLeaving(null)}
        actions={leaving ? [{
          label: leaving === 'others' ? t('security.signOutOthers') : t('security.signOutDevice'),
          icon: 'signOut', destructive: true, onPress: () => { void signOutDevice(leaving); },
        }] : []}
      />
    </>
  );
}

/** "JBSW Y3DP EHPK 3PXP": easier to type into a phone from a screen. */
function groupSecret(secret: string): string {
  return secret.replace(/(.{4})(?=.)/g, '$1 ');
}

function deviceName(device: Device, { t }: I18n): string {
  const name = describeUserAgent(device.user_agent);
  if (!name) return t('security.deviceUnknown');
  if (!name.browser) return name.system ? `${t('security.deviceApp')} · ${name.system}` : t('security.deviceApp');
  return name.system ? t('security.browserOn', { browser: name.browser, system: name.system }) : name.browser;
}
