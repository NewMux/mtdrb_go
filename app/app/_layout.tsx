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

import React, { useEffect } from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { Stack, useRouter, useSegments } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';

import { routeFor } from '@/features/onboarding';
import { I18nProvider, i18nFor } from '@/i18n';
import { AppProvider, useApp } from '@/state/app';
import { EmptyState, IconButton } from '@/ui/components';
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
    });
    return () => { cancelled = true; };
  }, [ready, db, account, revision, segment, router]);

  return null;
}

/**
 * The header buttons iOS draws itself: a glass circle holding a chevron to go
 * back, or an X to dismiss a sheet. On iOS the system supplies both, so these
 * exist only where the platform would otherwise show a bare arrow.
 */
function GlassBack({ icon, label }: { icon: 'chevronLeft' | 'close'; label: string }) {
  const router = useRouter();
  return (
    <View style={{ marginHorizontal: 8 }}>
      <IconButton icon={icon} label={label} size={36} onPress={() => router.back()} />
    </View>
  );
}
const backButton = Platform.OS === 'ios'
  ? {}
  : { headerLeft: ({ canGoBack }: { canGoBack?: boolean }) => (canGoBack ? <GlassBack icon="chevronLeft" label="Back" /> : null) };

/** A sheet: grabber, rounded top, the content behind dimmed and pushed back. */
const sheet = {
  presentation: Platform.OS === 'ios' ? 'formSheet' : 'modal',
  sheetGrabberVisible: true,
  sheetCornerRadius: 28,
  ...(Platform.OS === 'ios' ? {} : { headerLeft: () => <GlassBack icon="close" label="Close" /> }),
} as const;

function Shell() {
  const { ready, fatal } = useApp();
  const { c, scheme } = useTheme();

  // No local database means no app: every screen reads from it. Saying so
  // beats a spinner that never stops.
  if (fatal) {
    return (
      <View style={{ flex: 1, backgroundColor: c.bg, justifyContent: 'center' }}>
        <EmptyState
          icon="warning"
          hue="red"
          title="Can't open storage"
          message={`CoachPulse keeps everything on the device, and this browser will not let it.\n\n${fatal}`}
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
        <Stack.Screen name="client/[id]" options={{ title: '' }} />
        <Stack.Screen name="client/new" options={{ title: 'New Client', ...sheet }} />
        <Stack.Screen name="client/pick" options={{ title: 'Choose Client', ...sheet }} />
        <Stack.Screen name="client/goal" options={{ title: 'Goal', ...sheet }} />
        <Stack.Screen name="client/edit" options={{ title: 'Edit Client', ...sheet }} />
        <Stack.Screen name="client/parq" options={{ title: 'PAR-Q', ...sheet }} />
        <Stack.Screen name="client/waiver" options={{ title: 'Waiver', ...sheet }} />
        <Stack.Screen name="client/note" options={{ title: 'Note', ...sheet }} />
        <Stack.Screen name="client/injury" options={{ title: 'Injury', ...sheet }} />
        <Stack.Screen name="client/tags" options={{ title: 'Tags', ...sheet }} />
        <Stack.Screen name="client/measure" options={{ title: 'Measure', ...sheet }} />
        <Stack.Screen name="client/photos" options={{ title: 'Progress Photos' }} />
        <Stack.Screen name="client/photo" options={{ title: 'Photo', ...sheet }} />
        <Stack.Screen name="client/erase" options={{ title: 'Erase Client', ...sheet }} />
        <Stack.Screen name="client/report" options={{ title: 'Monthly Report', ...sheet }} />
        <Stack.Screen name="client/links" options={{ title: 'Shared Links', ...sheet }} />
        <Stack.Screen name="workout/[id]" options={{ title: 'Workout' }} />
        <Stack.Screen name="workout/share" options={{ title: 'Workout Recap', ...sheet }} />
        <Stack.Screen name="workout/summary" options={{ title: 'Summary', ...sheet, headerShown: false }} />
        <Stack.Screen name="sell-package" options={{ title: 'Sell a Package', ...sheet }} />
        <Stack.Screen name="payment" options={{ title: 'Record Payment', ...sheet }} />
        <Stack.Screen name="invoice/[id]" options={{ title: 'Invoice' }} />
        <Stack.Screen name="expense/new" options={{ title: 'Add Expense', ...sheet }} />
        <Stack.Screen name="expense/[id]" options={{ title: 'Expense' }} />
        <Stack.Screen name="reports" options={{ title: 'Reports' }} />
        <Stack.Screen name="session/new" options={{ title: 'Book Session', ...sheet }} />
        <Stack.Screen name="session/[id]" options={{ title: 'Session', ...sheet }} />
        <Stack.Screen name="program/[id]" options={{ title: '' }} />
        <Stack.Screen name="program/day" options={{ title: 'Training Day' }} />
        <Stack.Screen name="program/assign" options={{ title: 'Assign Program', ...sheet }} />
        <Stack.Screen name="exercises" options={{ title: 'Exercises', ...sheet }} />
        <Stack.Screen name="quick" options={{
          title: 'Create', ...sheet, headerShown: false,
          ...(Platform.OS === 'ios' ? { sheetAllowedDetents: [0.65, 0.95] } : {}),
        }} />
        <Stack.Screen name="settings/index" options={{
          title: 'Settings',
          ...(Platform.OS === 'ios' ? { headerLargeTitle: true, headerLargeTitleShadowVisible: false, headerLargeStyle: { backgroundColor: c.bg } } : {}),
        }} />
        <Stack.Screen name="settings/profile" options={{ title: 'Profile' }} />
        <Stack.Screen name="settings/practice" options={{ title: 'Practice Profile' }} />
        <Stack.Screen name="settings/timezone" options={{ title: 'Time Zone', ...sheet }} />
        <Stack.Screen name="settings/payments" options={{ title: 'Payment Details' }} />
        <Stack.Screen name="settings/payment-method" options={{ title: 'Way to Pay', ...sheet }} />
        <Stack.Screen name="settings/price-list" options={{ title: 'Price List' }} />
        <Stack.Screen name="settings/offer" options={{ title: 'Package', ...sheet }} />
        <Stack.Screen name="settings/session-types" options={{ title: 'Session Types' }} />
        <Stack.Screen name="settings/session-type" options={{ title: 'Session Type', ...sheet }} />
        <Stack.Screen name="settings/schedule" options={{ title: 'Working Hours' }} />
        <Stack.Screen name="settings/policies" options={{ title: 'Policies' }} />
        <Stack.Screen name="settings/preferences" options={{ title: 'Appearance and Units' }} />
        <Stack.Screen name="settings/security" options={{ title: 'Security' }} />
        <Stack.Screen name="settings/delete-account" options={{ title: 'Delete Account' }} />
        <Stack.Screen name="sync" options={{ title: 'Sync', ...sheet }} />
      </Stack>
    </>
  );
}

function Themed({ children }: { children: React.ReactNode }) {
  const { prefs } = useApp();
  return <ThemeProvider preference={prefs.theme}>{children}</ThemeProvider>;
}

/**
 * The language screens speak, through `useT()`.
 *
 * English with Latin digits for now: the screens are moving onto the
 * dictionary one by one, and a screen half in Arabic would be worse than one
 * wholly in English. The language setting and right-to-left layout come with
 * the Arabic pass (STATUS.md, "Arabic and right to left").
 */
const ENGLISH = i18nFor('en', 'latn');

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <I18nProvider value={ENGLISH}>
        <AppProvider>
          <Themed>
            <Shell />
          </Themed>
        </AppProvider>
      </I18nProvider>
    </SafeAreaProvider>
  );
}
