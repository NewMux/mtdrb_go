/**
 * The first thing a signed-out person sees.
 *
 * Three pages, one idea each — the three reasons a personal trainer switches
 * from a notebook and a spreadsheet — then the way in. A trainer who already
 * has an account is one tap from signing in on every page, and a demo build
 * (which has no server to sign up with) offers its sample practice instead.
 */

import React, { useRef, useState } from 'react';
import {
  Pressable, ScrollView, useWindowDimensions, View,
  type NativeScrollEvent, type NativeSyntheticEvent,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useT, type TKey } from '@/i18n';
import { DEMO, useApp } from '@/state/app';
import { useAttempt } from '@/state/notice';
import { Button, IconBubble, Spacer, T, tap, VStack } from '@/ui/components';
import type { IconName } from '@/ui/icon';
import { LanguageSwitch } from '@/ui/language';
import { space, useTheme, type Hue } from '@/ui/theme';

const PAGES: { key: 'programmes' | 'credits' | 'professional'; icon: IconName; hue: Hue }[] = [
  { key: 'programmes', icon: 'strength', hue: 'tint' },
  { key: 'credits', icon: 'shield', hue: 'green' },
  { key: 'professional', icon: 'invoice', hue: 'indigo' },
];

export default function WelcomeScreen() {
  const { t, isRTL } = useT();
  const { enterDemo } = useApp();
  const attempt = useAttempt();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { c } = useTheme();
  const { width } = useWindowDimensions();
  const scroller = useRef<ScrollView>(null);
  const [page, setPage] = useState(0);
  // The scroller reports offset 0 before it has been put on the first page.
  const placed = useRef(false);
  const [entering, setEntering] = useState(false);

  const pageWidth = Math.min(width, 560);

  // Every platform counts a right-to-left scroller's offset its own way, so
  // the pager itself always runs left to right and Arabic lays its pages out
  // from the far end: the first is on the right, and the next comes from the
  // left, as an Arabic reader turns a page.
  const pages = isRTL ? [...PAGES].reverse() : PAGES;
  const slot = (index: number) => (isRTL ? PAGES.length - 1 - index : index);
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!placed.current) return;
    const next = slot(Math.round(e.nativeEvent.contentOffset.x / pageWidth));
    if (next !== page && next >= 0 && next < PAGES.length) setPage(next);
  };
  const goTo = (index: number) => {
    tap('select');
    setPage(index);
    scroller.current?.scrollTo({ x: slot(index) * pageWidth, animated: true });
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top + space.xl, paddingBottom: insets.bottom + space.lg }}>
      <View style={{ width: pageWidth, alignSelf: 'center', flex: 1 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: space.xl, minHeight: 44 }}>
          <T variant="headline" tone="label2">{t('welcome.brand')}</T>
          <LanguageSwitch />
        </View>

        <ScrollView
          key={isRTL ? 'rtl' : 'ltr'}
          ref={scroller}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          onScroll={onScroll}
          scrollEventThrottle={32}
          style={{ flex: 1, direction: 'ltr' }}
          onContentSizeChange={() => {
            scroller.current?.scrollTo({ x: slot(page) * pageWidth, animated: false });
            placed.current = true;
          }}
        >
          {pages.map((p) => (
            <View
              key={p.key}
              style={{ width: pageWidth, paddingHorizontal: space.xxl, justifyContent: 'center', direction: isRTL ? 'rtl' : 'ltr' }}
              accessible
              accessibilityLabel={`${t(`welcome.${p.key}.title` as TKey)}. ${t(`welcome.${p.key}.body` as TKey)}`}
            >
              <VStack align="center" gap={space.lg}>
                <IconBubble icon={p.icon} hue={p.hue} size={96} />
                <Spacer size={space.sm} />
                <T variant="largeTitle" align="center">{t(`welcome.${p.key}.title` as TKey)}</T>
                <T variant="body" tone="label2" align="center">{t(`welcome.${p.key}.body` as TKey)}</T>
              </VStack>
            </View>
          ))}
        </ScrollView>

        {/* Page dots, each a 44pt target that jumps to its page. */}
        <View style={{ flexDirection: 'row', justifyContent: 'center' }} accessibilityRole="tablist">
          {PAGES.map((p, i) => (
            <Pressable
              key={p.key}
              accessibilityRole="tab"
              accessibilityLabel={t('welcome.pageOf', { n: i + 1, total: PAGES.length })}
              accessibilityState={{ selected: i === page }}
              onPress={() => goTo(i)}
              style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
            >
              <View style={{
                width: i === page ? 22 : 8, height: 8, borderRadius: 4,
                backgroundColor: i === page ? c.tint : c.fill,
              }} />
            </Pressable>
          ))}
        </View>

        <VStack gap={space.sm} style={{ paddingHorizontal: space.xl, marginTop: space.md }}>
          {DEMO ? (
            <>
              <Button
                label={t('welcome.explore')}
                icon="sparkles"
                variant="filled"
                full
                busy={entering}
                onPress={() => { setEntering(true); void attempt(enterDemo).finally(() => setEntering(false)); }}
              />
              <T variant="footnote" tone="label2" align="center" style={{ marginTop: space.xs }}>{t('welcome.demoNote')}</T>
            </>
          ) : (
            <>
              <Button label={t('welcome.getStarted')} variant="filled" full onPress={() => router.push('/sign-up')} />
              <Button label={t('welcome.haveAccount')} variant="plain" full onPress={() => router.push('/sign-in')} />
            </>
          )}
        </VStack>
      </View>
    </View>
  );
}
