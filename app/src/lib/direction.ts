/**
 * Which way the screens are laid out.
 *
 * On the web the document's `dir` changes in place. On a phone React Native
 * reads the direction once, as it starts, so changing it means restarting the
 * app's JavaScript — a second's blink, not a relaunch.
 *
 * `allowRTL` is given the same answer as `forceRTL` because each platform also
 * looks at the phone: left allowed, English on an Arabic phone would still be
 * mirrored.
 */

import { I18nManager, Platform } from 'react-native';
import { reloadAppAsync } from 'expo';

/** True on a phone laid out the other way from the language it should speak. */
export function needsRestart(rtl: boolean): boolean {
  return Platform.OS !== 'web' && I18nManager.isRTL !== rtl;
}

/** Turns the layout round and restarts into it. Resolves on the web at once. */
export async function restartInto(rtl: boolean): Promise<void> {
  if (Platform.OS === 'web') return;
  I18nManager.allowRTL(rtl);
  I18nManager.forceRTL(rtl);
  await reloadAppAsync('layout direction changed');
}
