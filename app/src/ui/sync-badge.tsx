/**
 * The sync indicator.
 *
 * Present in every tab header because the trainer's real question is never
 * "is it syncing" — it is "did what I just did survive". Three states answer
 * that: everything sent, N waiting, or N refused and needing a look.
 *
 * Offline is shown as a fact, not an error. This app is built to be used in a
 * basement. When all is well the badge shrinks to a single glyph so it does
 * not compete with the title.
 */

import React from 'react';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';

import { useT, type I18n } from '@/i18n';
import { DEMO, useApp, type SyncState } from '@/state/app';
import { Glass } from './glass';
import { Icon, type IconName } from './icon';
import { T, tap, toneColor } from './components';
import { useTheme, type Hue } from './theme';

export function SyncBadge() {
  const { sync } = useApp();
  const { c } = useTheme();
  const i18n = useT();
  const { t } = i18n;
  const router = useRouter();

  const { label, hue, icon, compact } = DEMO
    ? { label: sync.pending > 0 ? t('sync.queued', { count: sync.pending }) : t('settings.syncDemo'), hue: 'orange' as Hue, icon: 'offline' as IconName, compact: false }
    : describe(sync, i18n);
  const color = toneColor(c, hue);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('sync.status', { label })}
      onPress={() => { tap(); router.push('/sync'); }}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1, padding: 2, margin: -2 })}
    >
      <Glass interactive style={{ minHeight: 40, minWidth: 40, borderRadius: 20, paddingHorizontal: compact ? 0 : 12, alignItems: 'center', justifyContent: 'center' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Icon name={icon} size={16} color={color} />
          {compact ? null : <T variant="footnote" weight="600">{label}</T>}
        </View>
      </Glass>
    </Pressable>
  );
}

export function describe(sync: Pick<SyncState, 'running' | 'offline' | 'pending' | 'failed' | 'error'>, { t }: I18n): {
  label: string; hue: Hue; icon: IconName; compact: boolean;
} {
  if (sync.failed > 0) {
    return { label: t('sync.needsAttention', { count: sync.failed }), hue: 'red', icon: 'warning', compact: false };
  }
  if (sync.running) return { label: t('sync.syncing'), hue: 'tint', icon: 'sync', compact: true };
  if (sync.offline) {
    return sync.pending > 0
      ? { label: t('sync.waiting', { count: sync.pending }), hue: 'orange', icon: 'offline', compact: false }
      : { label: t('sync.offline'), hue: 'gray', icon: 'offline', compact: true };
  }
  if (sync.error) return { label: t('sync.error'), hue: 'red', icon: 'warning', compact: false };
  if (sync.pending > 0) return { label: t('sync.waiting', { count: sync.pending }), hue: 'orange', icon: 'sync', compact: false };
  return { label: t('sync.allSynced'), hue: 'green', icon: 'synced', compact: true };
}
