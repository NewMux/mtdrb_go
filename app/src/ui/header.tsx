/**
 * The edge of a stack header.
 *
 * iOS insets the buttons it is given. The headers drawn elsewhere put them
 * hard against the edge of the screen, so both sides go through here and
 * share one margin.
 */

import React from 'react';
import { Platform, View } from 'react-native';

import { space } from './theme';

export function HeaderSide({ children }: { children: React.ReactNode }) {
  if (Platform.OS === 'ios') return <>{children}</>;
  return <View style={{ marginHorizontal: space.sm }}>{children}</View>;
}
