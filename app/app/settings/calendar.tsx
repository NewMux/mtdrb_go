/**
 * The calendar feed: a private address a calendar app reads the sessions from.
 *
 * Needs signal, because the server makes the address and keeps only a hash of
 * it: it can be shown once and never again, only replaced. Client names are
 * left out unless asked for, since whoever has the address can read it.
 */

import React, { useState } from 'react';
import { Platform, Share, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';

import { NetworkError } from '@/api/client';
import type { Schema } from '@/api/conformance';
import { describeError } from '@/api/describe';
import { useT } from '@/i18n';
import { openOutside } from '@/lib/send-message';
import { DEMO, useApp, useRemote } from '@/state/app';
import { useAttempt } from '@/state/notice';
import { Banner, Body, Button, Card, EmptyState, Section, Spacer, T, tap, ToggleRow } from '@/ui/components';
import { useIsOwner } from '@/ui/settings';
import { ActionSheet } from '@/ui/sheet';
import { space } from '@/ui/theme';

type Feed = Schema<'CalendarFeed'>;
const AT = '/v1/settings/calendar-feed';
const NONE: Feed = { active: false, include_client_names: false, created_at: null };

export default function CalendarFeedScreen() {
  const { api } = useApp();
  const i18n = useT();
  const { t, date } = i18n;
  const owner = useIsOwner();
  const attempt = useAttempt();
  const current = useRemote<Feed>((a) => a.get<Feed>(AT), NONE);
  /** What the last change here answered; it carries the address, once. */
  const [made, setMade] = useState<Feed | null>(null);
  const [names, setNames] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<'make' | 'off' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<'replace' | 'off' | null>(null);
  const [copied, setCopied] = useState(false);

  const feed = made ?? current.data;
  const withNames = names ?? feed?.include_client_names ?? false;

  const change = async (what: 'make' | 'off', work: () => Promise<Feed>) => {
    if (DEMO) { setError(t('demo.readOnly')); return; }
    setBusy(what);
    setError(null);
    setCopied(false);
    try {
      setMade(await work());
      setNames(null);
      tap('success');
    } catch (cause) {
      setError(cause instanceof NetworkError ? t('errors.offline') : describeError(cause, i18n));
    } finally {
      setBusy(null);
    }
  };
  const make = () => change('make', () => api.post<Feed>(AT, { include_client_names: withNames }));
  const turnOff = () => change('off', async () => { await api.delete(AT); return NONE; });

  if (!owner) return <Body><EmptyState icon="lock" hue="gray" title={t('settings.readOnly')} /></Body>;
  if (!feed) {
    if (current.loading) return <Body><EmptyState icon="calendar" title={t('common.loading')} /></Body>;
    return (
      <Body>
        <EmptyState icon={current.offline ? 'offline' : 'warning'} hue="gray" title={t('reports.offlineTitle')}
          message={current.offline ? t('errors.offline') : describeError(current.error, i18n)} action={t('common.retry')} onAction={current.reload} />
      </Body>
    );
  }

  const url = feed.url;
  return (
    <>
      <Body>
        <T variant="subhead" tone="label2" style={{ marginHorizontal: space.xl }}>{t('calendarFeed.intro')}</T>

        {url ? (
          <Section title={t('calendarFeed.address')} footer={t('calendarFeed.addressNote')} plain>
            <Card>
              <T variant="subhead" style={{ writingDirection: 'ltr' }}>{url}</T>
              <Spacer size={space.md} />
              <View style={{ gap: space.sm }}>
                <Button label={t(copied ? 'calendarFeed.copied' : 'calendarFeed.copy')} icon={copied ? 'check' : 'copy'} variant="filled" full
                  onPress={() => { void attempt(async () => { await Clipboard.setStringAsync(url); setCopied(true); tap('success'); }); }} />
                {/* Only Apple's calendar takes a subscription from a link. */}
                {Platform.OS === 'ios' ? (
                  <Button label={t('calendarFeed.subscribe')} icon="calendar" variant="tinted" full
                    onPress={() => { void attempt(() => openOutside(url.replace(/^https?:/, 'webcal:'))); }} />
                ) : null}
                <Button label={t('calendarFeed.share')} icon="share" variant="tinted" full
                  onPress={() => { void attempt(async () => { await Share.share({ message: url }); }); }} />
              </View>
            </Card>
          </Section>
        ) : feed.active ? (
          <Banner style={{ marginHorizontal: space.lg, marginTop: space.lg }} tone="green" title={t('calendarFeed.on')}
            message={[
              feed.created_at ? t('calendarFeed.onSince', { date: date(feed.created_at, 'dayMonth') }) : null,
              t(feed.include_client_names ? 'calendarFeed.withNames' : 'calendarFeed.withoutNames'), t('calendarFeed.lost'),
            ].filter(Boolean).join(' ')} />
        ) : null}

        <Section footer={t('calendarFeed.namesBody')}>
          <ToggleRow first icon="person" hue="orange" title={t('calendarFeed.names')} value={withNames} onChange={setNames} />
        </Section>

        <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
          {error ? <Banner tone="orange" message={error} /> : null}
          <Button label={t(feed.active ? 'calendarFeed.replace' : 'calendarFeed.make')} icon="link" variant={feed.active ? 'gray' : 'filled'} full
            busy={busy === 'make'} disabled={busy !== null} onPress={() => { if (feed.active) setAsking('replace'); else void make(); }} />
          {feed.active ? (
            <Button label={t('calendarFeed.turnOff')} variant="destructive" full busy={busy === 'off'} disabled={busy !== null} onPress={() => setAsking('off')} />
          ) : null}
          <T variant="footnote" tone="label2">{t('calendarFeed.howGoogle')}</T>
        </View>
        <Spacer />
      </Body>
      <ActionSheet
        visible={asking === 'replace'}
        title={t('calendarFeed.replaceTitle')}
        message={t('calendarFeed.replaceBody')}
        onClose={() => setAsking(null)}
        actions={[{ label: t('calendarFeed.replace'), icon: 'link', onPress: () => { void make(); } }]}
      />
      <ActionSheet
        visible={asking === 'off'}
        title={t('calendarFeed.turnOffTitle')}
        message={t('calendarFeed.turnOffBody')}
        onClose={() => setAsking(null)}
        actions={[{ label: t('calendarFeed.turnOff'), icon: 'closeCircle', destructive: true, onPress: () => { void turnOff(); } }]}
      />
    </>
  );
}
