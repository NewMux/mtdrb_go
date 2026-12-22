/**
 * Settings: the practice, this device, and the account.
 *
 * Three groups because they live in three places. The practice's settings are
 * the server's, shared by everyone in it and printed on its invoices.
 * Preferences belong to this device: a trainer may want dark mode on the gym
 * tablet and light on their phone. The account is the person's.
 */

import React, { useState } from 'react';
import { View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import Constants from 'expo-constants';

import { unsentCount } from '@/db/owner';
import { listOffers } from '@/features/catalog';
import { allSessionTypes, paymentMethods, practiceProfile } from '@/features/settings';
import { useT } from '@/i18n';
import { openOutside } from '@/lib/send-message';
import { DEMO, useApp, useQuery } from '@/state/app';
import { useAction, useAttempt } from '@/state/notice';
import { Avatar, Body, ListRow, Section } from '@/ui/components';
import { countryName, useIsOwner } from '@/ui/settings';
import { ActionSheet } from '@/ui/sheet';
import { describe } from '@/ui/sync-badge';
import { space } from '@/ui/theme';

export default function SettingsScreen() {
  const { account, api, db, prefs, sync, syncNow, signOut } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const router = useRouter();
  const owner = useIsOwner();
  const status = describe(sync, i18n);

  const practice = useQuery((d) => practiceProfile(d), []).data;
  const methods = useQuery((d) => paymentMethods(d), []).data;
  const types = useQuery((d) => allSessionTypes(d), []).data;
  const offers = useQuery((d) => listOffers(d), []).data;
  const onSale = offers?.length ?? 0;

  const [asking, setAsking] = useState<'clean' | 'unsent' | null>(null);
  const [unsent, setUnsent] = useState(0);
  const { busy: checking, run } = useAction();
  const attempt = useAttempt();

  const go = (href: string) => router.push(href as Href);

  /**
   * Signing out clears this device, so anything still waiting is sent first.
   * Only what could not be sent is worth asking the trainer about.
   */
  const askToSignOut = () => run(async () => {
    if (!db) return;
    if (DEMO) { setAsking('clean'); return; }
    if (await unsentCount(db) > 0) await syncNow();
    const left = await unsentCount(db);
    setUnsent(left);
    setAsking(left > 0 ? 'unsent' : 'clean');
  });

  const daysOpen = Object.keys(practice?.workingHours ?? {}).length;
  const main = methods?.[0];

  return (
    <Body>
      <Section>
        <ListRow
          first
          leading={<Avatar name={account?.display_name ?? ''} size={52} />}
          title={account?.display_name ?? ''}
          subtitle={account?.email ?? ''}
          onPress={() => go('/settings/profile')}
        />
      </Section>

      <Section title={t('settings.groupPractice')}>
        <ListRow first icon="globe" hue="tint" title={t('settings.practiceRow')} value={countryName(practice?.country ?? null, i18n)} onPress={() => go('/settings/practice')} />
        <ListRow icon="bank" hue="teal" title={t('settings.paymentsRow')} value={methods ? main?.label ?? t('settings.paymentsNone') : undefined} onPress={() => go('/settings/payments')} />
        <ListRow icon="tag" hue="green" title={t('priceList.row')} value={offers ? (onSale > 0 ? i18n.number(onSale) : t('priceList.rowNone')) : undefined} onPress={() => go('/settings/price-list')} />
        <ListRow icon="calendar" hue="purple" title={t('settings.typesRow')} value={types ? i18n.number(types.filter((x) => !x.archived).length) : undefined} onPress={() => go('/settings/session-types')} />
        <ListRow icon="clock" hue="indigo" title={t('settings.scheduleRow')} value={daysOpen > 0 ? t('settings.daysOpen', { count: daysOpen }) : undefined} onPress={() => go('/settings/schedule')} />
        <ListRow icon="shield" hue="orange" title={t('settings.policiesRow')} onPress={() => go('/settings/policies')} />
        {owner ? <ListRow icon="link" hue="red" title={t('settings.calendarRow')} onPress={() => go('/settings/calendar')} /> : null}
        {owner ? (
          <ListRow
            icon="sparkles"
            hue="pink"
            title={t('onboarding.rerun')}
            onPress={() => router.push({ pathname: '/onboarding', params: { from: 'settings' } })}
          />
        ) : null}
      </Section>

      <Section title={t('settings.groupDevice')}>
        <ListRow first icon="circleHalf" hue="indigo" title={t('settings.preferencesRow')} value={t(i18n.locale === 'ar' ? 'prefs.arabic' : 'prefs.english')} onPress={() => go('/settings/preferences')} />
        <ListRow icon="sync" hue={status.hue} title={t('settings.syncRow')} value={DEMO ? t('settings.syncDemo') : status.label} onPress={() => go('/sync')} />
      </Section>

      <Section title={t('settings.groupAccount')}>
        <ListRow first icon="lock" hue="green" title={t('settings.securityRow')} onPress={() => go('/settings/security')} />
        <ListRow icon="trash" hue="red" title={t('security.deleteTitle')} onPress={() => go('/settings/delete-account')} />
      </Section>

      <Section title={t('settings.groupAbout')} footer={DEMO ? t('settings.demoNote') : undefined}>
        <ListRow first title={t('legal.privacy')} onPress={() => { void attempt(() => openOutside(api.url('/legal/privacy'))); }} />
        <ListRow title={t('legal.terms')} onPress={() => { void attempt(() => openOutside(api.url('/legal/terms'))); }} />
        <ListRow title={t('settings.version')} value={Constants.expoConfig?.version ?? ''} accessory="none" />
      </Section>

      <Section>
        <ListRow first title={checking ? t('settings.checking') : t('settings.signOutAction')} destructive={!checking} titleTone={checking ? 'label2' : undefined} accessory="none" onPress={() => { void askToSignOut(); }} />
      </Section>
      <View style={{ height: space.lg }} />

      <ActionSheet
        visible={asking === 'clean'}
        title={t('settings.signOutTitle')}
        message={DEMO ? t('settings.signOutDemo') : t('settings.signOutBody')}
        onClose={() => setAsking(null)}
        actions={[{ label: t('settings.signOutAction'), icon: 'signOut', destructive: true, onPress: () => { void attempt(() => signOut()); } }]}
      />
      <ActionSheet
        visible={asking === 'unsent'}
        title={t('settings.unsentTitle')}
        message={t('settings.unsentBody', { count: unsent })}
        onClose={() => setAsking(null)}
        actions={[
          { label: t('settings.keepAndSignOut'), detail: t('settings.keepAndSignOutHint'), icon: 'signOut', onPress: () => { void attempt(() => signOut({ keepUnsent: true })); } },
          { label: t('settings.dropAndSignOut'), detail: t('settings.dropAndSignOutHint'), icon: 'trash', destructive: true, onPress: () => { void attempt(() => signOut()); } },
        ]}
      />
    </Body>
  );
}
