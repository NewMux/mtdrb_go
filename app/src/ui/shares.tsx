/** Sending a client a page: minting its link, and choosing how it travels. */

import React, { useState } from 'react';
import { Share, View } from 'react-native';
import { useRouter } from 'expo-router';

import type { ApiClient } from '@/api/client';
import { NetworkError } from '@/api/client';
import { describeError } from '@/api/describe';
import { sendMessage } from '@/lib/send-message';
import { heldBack, type NewShareLink, type PersonalRecord } from '@/features/shares';
import type { Units } from '@/features/goals';
import { useT } from '@/i18n';
import { shipped } from '@/i18n/library';
import { DEMO, useApp } from '@/state/app';
import { useAttempt } from '@/state/notice';
import { Banner, Button, ListRow, Section, tap } from './components';
import { load } from './format';
import { ActionSheet } from './sheet';
import { space } from './theme';

/**
 * The button under a preview. The link is made only when it is pressed, and
 * the server builds the page from its own copy of the data, so whatever this
 * device still holds goes up first; if some of it will not, nothing is sent
 * rather than a page that differs from the preview above.
 */
export function ShareActions({
  label, phone, mint, message, text, version, disabled,
}: {
  label: string;
  phone: string | null;
  mint: (api: ApiClient) => Promise<NewShareLink>;
  message: (url: string) => string;
  /** The same thing in words, offered where a link cannot be made. */
  text?: () => string;
  /** Everything the page says, so that the same page is not minted twice and a changed one is. */
  version: string;
  disabled?: boolean;
}) {
  const { db, api, syncNow } = useApp();
  const i18n = useT();
  const { t } = i18n;
  const router = useRouter();
  const attempt = useAttempt();
  const [refused, setRefused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [made, setMade] = useState<{ version: string; url: string } | null>(null);
  const [outgoing, setOutgoing] = useState<{ text: string; url?: string } | null>(null);

  const create = async () => {
    if (!db) return;
    if (DEMO) { setProblem(t('demo.readOnly')); return; }
    setProblem(null);
    setRefused(false);
    if (made?.version === version) { setOutgoing({ text: message(made.url), url: made.url }); return; }
    setBusy(true);
    try {
      const report = await syncNow();
      if (report?.offline) { setProblem(t('shares.offline')); return; }
      const held = await heldBack(db);
      if (held) {
        setRefused(held === 'refused');
        setProblem(t(held === 'refused' ? 'shares.refused' : 'shares.notSynced'));
        return;
      }
      const { url } = await mint(api);
      setMade({ version, url });
      setOutgoing({ text: message(url), url });
      tap('success');
    } catch (cause) {
      setProblem(cause instanceof NetworkError ? t('shares.offline') : describeError(cause, i18n));
    } finally {
      setBusy(false);
    }
  };

  const send = async (channel: 'whatsapp' | 'sms') => {
    if (outgoing && !(await sendMessage(channel, phone, outgoing.text))) { setRefused(false); setProblem(t('shares.cannotOpen')); }
  };

  return (
    <View style={{ paddingHorizontal: space.lg, marginTop: space.xl, gap: space.md }}>
      {problem ? (
        <Banner tone="orange" message={problem} action={refused ? t('shares.openSync') : undefined} onAction={() => router.push('/sync')} />
      ) : null}
      <Button label={label} icon="link" variant="filled" full busy={busy} disabled={disabled} onPress={() => { void create(); }} />
      {text ? (
        <Button label={t('shares.sendText')} icon="message" variant="gray" full disabled={disabled || busy}
          onPress={() => { setProblem(null); setRefused(false); setOutgoing({ text: text() }); }} />
      ) : null}
      <ActionSheet
        visible={outgoing !== null}
        title={t('shares.sendTitle')}
        message={outgoing?.url ? t('shares.sendBody') : undefined}
        onClose={() => setOutgoing(null)}
        actions={[
          { label: t('shares.whatsapp'), icon: 'message', hue: 'green', onPress: () => { void send('whatsapp'); } },
          { label: t('shares.sms'), icon: 'message', onPress: () => { void send('sms'); } },
          {
            label: t('shares.more'), icon: 'share',
            // After this sheet has gone: iOS will not present one over another.
            onPress: () => { const o = outgoing; if (o) setTimeout(() => { void attempt(() => Share.share({ message: o.text })); }, 300); },
          },
        ]}
      />
    </View>
  );
}

export function RecordRows({ records, units }: { records: PersonalRecord[]; units: Units }) {
  const { t } = useT();
  if (records.length === 0) return null;
  return (
    <Section title={t('shares.records')}>
      {records.map((r, i) => (
        <ListRow key={i} first={i === 0} icon="trophy" hue="yellow" title={shipped(r.exercise)} lines={2}
          subtitle={t('shares.recordLine', { now: load(r.e1rm_grams, units), before: load(r.previous_e1rm_grams, units) })}
          value={`${load(r.load_grams, units)} × ${r.reps}`} />
      ))}
    </Section>
  );
}
