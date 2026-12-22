/**
 * What every screen sits in: a place to say that something failed, and a net
 * under it so that one broken screen is one broken screen.
 *
 * The stack wraps each of its screens in `ScreenFrame` (`screenLayout` in
 * app/_layout.tsx) and each tab is exported through `inTab`, so nothing inside
 * a screen has to remember to.
 */

import React, { useEffect } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { currentI18n, I18nProvider, useT } from '@/i18n';
import { NoticeProvider, useNotice, useNoticeActions } from '@/state/notice';
import { Button, EmptyState, T, tap } from './components';
import { Glass } from './glass';
import { Icon } from './icon';
import { radius, space, TAB_BAR_CLEARANCE, ThemeProvider, TOUCH, useTheme } from './theme';

export function ScreenFrame({ children, tabs }: {
  children: React.ReactNode;
  /** Under the floating tab bar, which the notice has to clear. */
  tabs?: boolean;
}) {
  return (
    <Net tabs={tabs}>
      <NoticeProvider>
        {children}
        <Notice above={tabs ? TAB_BAR_CLEARANCE - space.lg : 0} />
      </NoticeProvider>
    </Net>
  );
}

/** The message over the bottom of a screen: why the last press failed, or what could not be read. */
function Notice({ above }: { above: number }) {
  const { message, reads } = useNotice();
  const { clear } = useNoticeActions();
  const { c } = useTheme();
  const { t } = useT();
  const insets = useSafeAreaInsets();
  const text = message ?? (reads.size > 0 ? t('errors.read') : null);

  useEffect(() => {
    if (!text) return;
    tap('warning');
    // A keyboard left open would cover it.
    Keyboard.dismiss();
    // Android and the web read a live region out by themselves; iOS has to be told.
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(text);
  }, [text]);

  if (!text) return null;
  const retry = message === null;
  return (
    <View pointerEvents="box-none" style={[styles.wrap, { bottom: insets.bottom + space.md + above }]}>
      <Glass intensity={90} style={styles.panel}>
        <View style={styles.row} accessibilityRole="alert" accessibilityLiveRegion="assertive">
          <Icon name="warning" size={20} color={c.red} />
          <T variant="subhead" style={{ flex: 1, paddingVertical: space.md }}>{text}</T>
          {retry ? (
            <Pressable accessibilityRole="button" style={styles.action}
              onPress={() => { tap('select'); for (const again of [...reads.values()]) again(); }}>
              <T variant="subhead" weight="600" tone="tint">{t('common.retry')}</T>
            </Pressable>
          ) : (
            <Pressable accessibilityRole="button" accessibilityLabel={t('common.dismiss')} style={styles.action} onPress={() => { tap('select'); clear(); }}>
              <Icon name="close" size={16} color={c.label2} />
            </Pressable>
          )}
        </View>
      </Glass>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', start: space.lg, end: space.lg, alignItems: 'center', zIndex: 10 },
  panel: {
    width: '100%', maxWidth: 520, borderRadius: radius.lg,
    shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 20, shadowOffset: { width: 0, height: 8 },
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingStart: space.lg },
  action: { minWidth: TOUCH, minHeight: TOUCH, paddingHorizontal: space.lg, alignItems: 'center', justifyContent: 'center' },
});

/**
 * Catches a crash while drawing one screen. Trying again draws the screen from
 * nothing, which is enough for a value that was not ready; leaving is there
 * for when it is not.
 */
class Net extends React.Component<{ children: React.ReactNode; tabs?: boolean }, { error: unknown; failed: boolean }> {
  override state = { error: null, failed: false };

  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true };
  }

  override componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error('a screen crashed:', error, info.componentStack);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    // In a tab the other tabs are the way out.
    return <Crashed retry={() => this.setState({ error: null, failed: false })} leave={!this.props.tabs} />;
  }
}

function Crashed({ retry, leave }: { retry: () => void; leave: boolean }) {
  const router = useRouter();
  const { t } = useT();
  return (
    <CrashPage retry={retry}>
      {leave ? (
        <Button label={t('shell.crashLeave')} variant="plain"
          onPress={() => { if (router.canGoBack()) router.back(); else router.replace('/'); }} />
      ) : null}
    </CrashPage>
  );
}

function CrashPage({ retry, children }: { retry: () => void; children?: React.ReactNode }) {
  const { c } = useTheme();
  const { t } = useT();
  return (
    <View accessibilityRole="alert" style={{ flex: 1, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center' }}>
      <EmptyState icon="warning" hue="orange" title={t('shell.crashTitle')} message={t('shell.crashBody')}
        action={t('shell.crashRetry')} onAction={retry} />
      {children}
    </View>
  );
}

/**
 * The last net, for a crash outside any screen. The providers that know the
 * language and the theme may be what crashed, so it brings its own.
 */
export function AppCrashed({ retry }: { retry: () => void }) {
  return (
    <I18nProvider value={currentI18n()}>
      <ThemeProvider>
        <CrashPage retry={retry} />
      </ThemeProvider>
    </I18nProvider>
  );
}

/** A tab, framed. Here and not in the tab layout, because the iOS tab bar has no `screenLayout`. */
export function inTab(Screen: React.ComponentType): React.ComponentType {
  return function Tab() {
    return <ScreenFrame tabs><Screen /></ScreenFrame>;
  };
}
