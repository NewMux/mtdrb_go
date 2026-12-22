/**
 * The root layout.
 *
 * Holds the provider everything else reads from, the theme, and the one piece
 * of routing logic that is not a screen: whether the trainer is signed in.
 *
 * Pushed screens use the native stack header, which on iOS 26+ is the system
 * glass bar with its own back button. Forms open as sheets — the iOS idiom
 * for "do this, then come back".
 */

import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { Stack, useRouter, useSegments, type ErrorBoundaryProps } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';

import { routeFor } from '@/features/onboarding';
import { I18nProvider, i18nFor, useT } from '@/i18n';
import { AppProvider, useApp } from '@/state/app';
import { EmptyState, IconButton } from '@/ui/components';
import { HeaderSide } from '@/ui/header';
import { AppCrashed, ScreenFrame } from '@/ui/screen';
import { ThemeProvider, useTheme } from '@/ui/theme';

/**
 * Sends the trainer to the right place (src/features/onboarding gateRoute):
 * the welcome pages when signed out, the set-up wizard while a new practice
 * is still to be set up, and the app otherwise.
 *
 * Deliberately waits for `ready`: redirecting before the stored account is
 * restored would flash a login screen at someone who is signed in, every
 * single launch. And it waits for the set-up answer about *this* account, so
 * a trainer who has just signed up is not shown Today for a frame on the way
 * to the wizard.
 */
function AuthGate() {
  const { ready, db, account, revision } = useApp();
  const segments = useSegments();
  const router = useRouter();
  const segment = segments[0];

  useEffect(() => {
    if (!ready || !db) return;
    // Decided from the database as it is now, never from a remembered answer
    // (routeFor says why). Until it answers nobody is moved, so a trainer who
    // has just signed up stays on the sign-up page rather than seeing Today.
    let cancelled = false;
    void routeFor(db, account, segment).then((target) => {
      if (!cancelled && target) router.replace(target);
    }).catch((cause) => console.warn('failed:', cause)); // Nobody is moved; the next change asks again.
    return () => { cancelled = true; };
  }, [ready, db, account, revision, segment, router]);

  return null;
}

/**
 * The header buttons iOS draws itself: a glass circle holding a chevron to go
 * back, or an X to dismiss a sheet. On iOS the system supplies both, so these
 * exist only where the platform would otherwise show a bare arrow.
 */
function GlassBack({ icon }: { icon: 'chevronLeft' | 'close' }) {
  const router = useRouter();
  const { t } = useT();
  return (
    <HeaderSide>
      <IconButton icon={icon} label={t(icon === 'close' ? 'common.close' : 'common.back')} size={36} onPress={() => router.back()} />
    </HeaderSide>
  );
}
const backButton = Platform.OS === 'ios'
  ? {}
  : { headerLeft: ({ canGoBack }: { canGoBack?: boolean }) => (canGoBack ? <GlassBack icon="chevronLeft" /> : null) };

/** A sheet: grabber, rounded top, the content behind dimmed and pushed back. */
const sheet = {
  presentation: Platform.OS === 'ios' ? 'formSheet' : 'modal',
  sheetGrabberVisible: true,
  sheetCornerRadius: 28,
  ...(Platform.OS === 'ios' ? {} : { headerLeft: () => <GlassBack icon="close" /> }),
} as const;

function Shell() {
  const { ready, fatal } = useApp();
  const { c, scheme } = useTheme();
  const { t } = useT();

  // No local database means no app: every screen reads from it. Saying so
  // beats a spinner that never stops.
  if (fatal) {
    return (
      <View style={{ flex: 1, backgroundColor: c.bg, justifyContent: 'center' }}>
        <EmptyState
          icon="warning"
          hue="red"
          title={t('shell.storageTitle')}
          message={`${t('shell.storageBody')}\n\n${fatal}`}
        />
      </View>
    );
  }

  if (!ready) {
    return (
      <View style={{ flex: 1, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={c.label2} size="large" />
      </View>
    );
  }

  return (
    <>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <AuthGate />
      <Stack
        screenLayout={({ children }) => <ScreenFrame>{children}</ScreenFrame>}
        screenOptions={{
          headerStyle: { backgroundColor: c.bg },
          headerTintColor: c.tint,
          headerTitleStyle: { color: c.label, fontWeight: '600' },
          headerShadowVisible: false,
          headerBackButtonDisplayMode: 'minimal',
          headerTitleAlign: 'center',
          ...backButton,
          headerTransparent: Platform.OS === 'ios',
          headerBlurEffect: Platform.OS === 'ios' ? (scheme === 'dark' ? 'systemChromeMaterialDark' : 'systemChromeMaterialLight') : undefined,
          contentStyle: { backgroundColor: c.bg },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="welcome" options={{ headerShown: false, animation: 'fade' }} />
        <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        <Stack.Screen name="sign-up" options={{ headerShown: false }} />
        <Stack.Screen name="forgot-password" options={{ headerShown: false }} />
        <Stack.Screen name="reset-password" options={{ headerShown: false }} />
        <Stack.Screen name="onboarding" options={{ headerShown: false, gestureEnabled: false }} />
        <Stack.Screen name="+not-found" options={{ title: '' }} />
        <Stack.Screen name="client/[id]" options={{ title: '' }} />
        <Stack.Screen name="client/new" options={{ title: t('titles.newClient'), ...sheet }} />
        <Stack.Screen name="client/pick" options={{ title: t('titles.pickClient'), ...sheet }} />
        <Stack.Screen name="client/goal" options={{ title: t('titles.goal'), ...sheet }} />
        <Stack.Screen name="client/edit" options={{ title: t('titles.editClient'), ...sheet }} />
        <Stack.Screen name="client/parq" options={{ title: t('titles.parq'), ...sheet }} />
        <Stack.Screen name="client/waiver" options={{ title: t('titles.waiver'), ...sheet }} />
        <Stack.Screen name="client/note" options={{ title: t('titles.note'), ...sheet }} />
        <Stack.Screen name="client/injury" options={{ title: t('titles.injury'), ...sheet }} />
        <Stack.Screen name="client/tags" options={{ title: t('titles.tags'), ...sheet }} />
        <Stack.Screen name="client/measure" options={{ title: t('titles.measure'), ...sheet }} />
        <Stack.Screen name="client/photos" options={{ title: t('titles.photos') }} />
        <Stack.Screen name="client/photo" options={{ title: t('titles.photo'), ...sheet }} />
        <Stack.Screen name="client/erase" options={{ title: t('titles.eraseClient'), ...sheet }} />
        <Stack.Screen name="client/report" options={{ title: t('titles.report'), ...sheet }} />
        <Stack.Screen name="client/links" options={{ title: t('titles.links'), ...sheet }} />
        <Stack.Screen name="workout/[id]" options={{ title: t('titles.workout') }} />
        <Stack.Screen name="workout/share" options={{ title: t('titles.recap'), ...sheet }} />
        <Stack.Screen name="workout/summary" options={{ title: t('titles.summary'), ...sheet, headerShown: false }} />
        <Stack.Screen name="sell-package" options={{ title: t('titles.sell'), ...sheet }} />
        <Stack.Screen name="payment" options={{ title: t('titles.payment'), ...sheet }} />
        <Stack.Screen name="invoice/[id]" options={{ title: t('titles.invoice') }} />
        <Stack.Screen name="expense/new" options={{ title: t('titles.newExpense'), ...sheet }} />
        <Stack.Screen name="expense/[id]" options={{ title: t('titles.expense') }} />
        <Stack.Screen name="recurring/index" options={{ title: t('titles.recurring') }} />
        <Stack.Screen name="recurring/edit" options={{ title: t('titles.recurringEdit'), ...sheet }} />
        <Stack.Screen name="insights" options={{ title: t('titles.insights') }} />
        <Stack.Screen name="reports" options={{ title: t('titles.reports') }} />
        <Stack.Screen name="session/new" options={{ title: t('titles.book'), ...sheet }} />
        <Stack.Screen name="session/[id]" options={{ title: t('titles.session'), ...sheet }} />
        <Stack.Screen name="program/[id]" options={{ title: '' }} />
        <Stack.Screen name="program/day" options={{ title: t('titles.day') }} />
        <Stack.Screen name="program/assign" options={{ title: t('titles.assign'), ...sheet }} />
        <Stack.Screen name="exercises" options={{ title: t('titles.exercises'), ...sheet }} />
        <Stack.Screen name="quick" options={{
          title: t('titles.create'), ...sheet, headerShown: false,
          ...(Platform.OS === 'ios' ? { sheetAllowedDetents: [0.65, 0.95] } : {}),
        }} />
        <Stack.Screen name="settings/index" options={{
          title: t('titles.settings'),
          ...(Platform.OS === 'ios' ? { headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerLargeStyle: { backgroundColor: c.bg } } : {}),
        }} />
        <Stack.Screen name="settings/profile" options={{ title: t('titles.profile') }} />
        <Stack.Screen name="settings/practice" options={{ title: t('titles.practice') }} />
        <Stack.Screen name="settings/timezone" options={{ title: t('titles.timezone'), ...sheet }} />
        <Stack.Screen name="settings/payments" options={{ title: t('titles.payments') }} />
        <Stack.Screen name="settings/payment-method" options={{ title: t('titles.paymentMethod'), ...sheet }} />
        <Stack.Screen name="settings/price-list" options={{ title: t('titles.priceList') }} />
        <Stack.Screen name="settings/offer" options={{ title: t('titles.offer'), ...sheet }} />
        <Stack.Screen name="settings/session-types" options={{ title: t('titles.sessionTypes') }} />
        <Stack.Screen name="settings/session-type" options={{ title: t('titles.sessionType'), ...sheet }} />
        <Stack.Screen name="settings/schedule" options={{ title: t('titles.schedule') }} />
        <Stack.Screen name="settings/policies" options={{ title: t('titles.policies') }} />
        <Stack.Screen name="settings/calendar" options={{ title: t('titles.calendarFeed') }} />
        <Stack.Screen name="settings/preferences" options={{ title: t('titles.preferences') }} />
        <Stack.Screen name="settings/security" options={{ title: t('titles.security') }} />
        <Stack.Screen name="settings/delete-account" options={{ title: t('titles.deleteAccount') }} />
        <Stack.Screen name="sync" options={{ title: t('titles.sync'), ...sheet }} />
      </Stack>
    </>
  );
}

function Themed({ children }: { children: React.ReactNode }) {
  const { prefs } = useApp();
  return <ThemeProvider preference={prefs.theme}>{children}</ThemeProvider>;
}

/**
 * The language screens speak, through `useT()`, and the way they are laid out.
 *
 * A browser takes its direction from the document, and react-native-web takes
 * the direction of `start` and `end` styles from the nearest view with a
 * language on it, so both are set. On a phone the layout was settled as the
 * app started (src/lib/direction).
 *
 * Arabic is written with 0–9: that is how prices, phone numbers and bank
 * references are written in Gulf business, and what the trainer's invoices
 * show. Fields accept ٠–٩ as well (ui/format.ts).
 */
function Language({ children }: { children: React.ReactNode }) {
  const { locale } = useApp();
  const i18n = i18nFor(locale, 'latn');
  const page = useRef<View>(null);
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return;
    // The pages are exported in English, and React leaves the attributes of
    // exported markup as it finds them, so the view's own are set here too.
    for (const element of [document.documentElement, page.current as unknown as HTMLElement | null]) {
      element?.setAttribute('lang', locale);
      element?.setAttribute('dir', i18n.dir);
    }
  }, [locale, i18n.dir]);
  return (
    <I18nProvider value={i18n}>
      {Platform.OS === 'web'
        ? <View ref={page} {...({ lang: locale, dir: i18n.dir } as object)} style={{ flex: 1 }}>{children}</View>
        : children}
    </I18nProvider>
  );
}

/** expo-router draws this in place of everything when the crash is outside a screen. */
export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
  return <AppCrashed retry={() => { void retry(); }} />;
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AppProvider>
        <Language>
          <Themed>
            <Shell />
          </Themed>
        </Language>
      </AppProvider>
    </SafeAreaProvider>
  );
}
