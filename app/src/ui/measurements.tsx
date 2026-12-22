/** The tape measure on a client's page: each place, where it is now, and how it has moved. */

import React, { useState } from 'react';
import { Pressable, View } from 'react-native';

import { siteLabel } from '@/features/goals';
import type { SiteSeries } from '@/features/measurements';
import { useT } from '@/i18n';
import { LineChart, Sparkline } from './charts';
import { HStack, IconTile, Section, T, tap, VStack } from './components';
import { centimetres } from './format';
import { space, useTheme } from './theme';

/** "+1.5 cm", "−3 cm". */
export function signedCentimetres(mm: number): string {
  return `${mm > 0 ? '+' : mm < 0 ? '−' : ''}${centimetres(Math.abs(mm))}`;
}

export function SiteCharts({ series }: { series: SiteSeries[] }) {
  const { c } = useTheme();
  const { t, date } = useT();
  const [open, setOpen] = useState<string | null>(null);
  if (series.length === 0) return null;
  return (
    <Section title={t('measure.aroundTitle')}>
      {series.map((s, i) => {
        const since = date(s.points[0]!.on, 'short');
        const moved = s.change === null ? t('measure.once', { date: since })
          : s.change === 0 ? t('measure.noChange', { date: since })
            : t('measure.since', { change: signedCentimetres(s.change), date: since });
        const shown = open === s.site;
        return (
          <View key={s.site} style={i > 0 ? { borderTopWidth: 0.5, borderTopColor: c.separator } : undefined}>
            <Pressable
              accessibilityRole="button" accessibilityState={{ expanded: shown }}
              accessibilityLabel={`${siteLabel(s.site, t)}, ${centimetres(s.latest)}, ${moved}`}
              onPress={() => { tap('select'); setOpen(shown ? null : s.site); }}
              style={({ pressed }) => [{ padding: space.lg }, pressed && { backgroundColor: c.fill2 }]}
            >
              <HStack gap={space.md}>
                <IconTile icon="ruler" hue="teal" size={32} />
                <VStack gap={0} style={{ flex: 1 }}>
                  <T variant="body" weight="600" lines={1}>{siteLabel(s.site, t)}</T>
                  <T variant="footnote" tone="label2">{moved}</T>
                </VStack>
                <VStack gap={2} align="flex-end">
                  <T variant="headline">{centimetres(s.latest)}</T>
                  {s.points.length > 1 ? <Sparkline values={s.points.map((p) => p.mm)} hue="teal" width={48} height={16} /> : null}
                </VStack>
              </HStack>
            </Pressable>
            {shown && s.points.length > 1 ? (
              <View style={{ paddingHorizontal: space.lg, paddingBottom: space.lg }}>
                <LineChart hue="teal" data={s.points.map((p) => ({ label: date(p.on, 'short'), value: p.mm }))} format={(v) => centimetres(v)} />
              </View>
            ) : null}
          </View>
        );
      })}
    </Section>
  );
}
