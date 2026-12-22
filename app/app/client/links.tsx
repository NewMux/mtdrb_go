/**
 * What a client can still open, and closing it.
 *
 * Read from the server each time: a link may have been closed or replaced on
 * another device, and this is the one screen that must not be wrong about it.
 */

import React, { useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';

import { describeError } from '@/api/describe';
import { demoShareLinks, revokeShareLink, shareLinks, type ShareLink } from '@/features/shares';
import { useT } from '@/i18n';
import { DEMO, useApp, useQuery, useRemote } from '@/state/app';
import { Banner, Body, EmptyState, IconButton, ListRow, Section, tap } from '@/ui/components';
import { ActionSheet } from '@/ui/sheet';
import { space, useTheme } from '@/ui/theme';

export default function SharedLinksScreen() {
  const { client } = useLocalSearchParams<{ client: string }>();
  const { api } = useApp();
  const { c } = useTheme();
  const i18n = useT();
  const { t, date } = i18n;
  const remote = useRemote<ShareLink[]>((a) => shareLinks(a, client), []);
  const sample = useQuery((d) => (DEMO ? demoShareLinks(d, client) : Promise.resolve([])), [client]);
  const [closing, setClosing] = useState<ShareLink | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const links = DEMO ? sample.data : remote.data;
  const name = (l: ShareLink) => (l.kind === 'workout'
    ? t('shares.linkWorkout', { date: date(l.day, 'medium') })
    : t('shares.linkReport', { month: date(l.day, 'month') }));

  const close = async (link: ShareLink) => {
    if (DEMO) { setProblem(t('demo.readOnly')); return; }
    setProblem(null);
    try {
      await revokeShareLink(api, link.id);
      tap('success');
    } catch (cause) {
      setProblem(describeError(cause, i18n));
    }
    // After a refusal too: the usual one is that it is already closed.
    remote.reload();
  };

  return (
    <>
      <Stack.Screen options={{ title: t('shares.linksTitle') }} />
      <Body refreshing={remote.loading && links !== null} onRefresh={remote.reload}>
        {problem ? <Banner style={{ marginHorizontal: space.lg }} tone="orange" message={problem} /> : null}
        {links && links.length > 0 ? (
          <Section footer={t('shares.linksHint')}>
            {links.map((l, i) => (
              <ListRow
                key={l.id} first={i === 0} lines={2}
                icon={l.kind === 'workout' ? 'strength' : 'trend'} hue={l.kind === 'workout' ? 'orange' : 'indigo'}
                title={name(l)}
                subtitle={t('shares.linkDates', { sent: date(new Date(l.created_at), 'short'), closes: date(new Date(l.expires_at), 'dayMonth') })}
                trailing={<IconButton icon="trash" size={44} variant="gray" hue="red" label={t('shares.closeNamed', { link: name(l) })} onPress={() => setClosing(l)} />}
              />
            ))}
          </Section>
        ) : links ? (
          <EmptyState icon="link" title={t('shares.linksEmpty')} message={t('shares.linksEmptyBody')} />
        ) : remote.error ? (
          <EmptyState icon={remote.offline ? 'offline' : 'warning'} hue="gray"
            title={remote.offline ? t('sync.offline') : t('common.somethingWrong')}
            message={remote.offline ? t('shares.linksOffline') : describeError(remote.error, i18n)}
            action={t('common.retry')} onAction={remote.reload} />
        ) : <ActivityIndicator color={c.label2} style={{ marginTop: space.xxl }} />}
      </Body>
      <ActionSheet
        visible={closing !== null}
        title={t('shares.closeTitle')}
        message={t('shares.closeBody')}
        onClose={() => setClosing(null)}
        actions={[{ label: t('shares.close'), icon: 'trash', destructive: true, onPress: () => { if (closing) void close(closing); } }]}
      />
    </>
  );
}
