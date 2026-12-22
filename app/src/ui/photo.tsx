/**
 * Showing a progress photo, wherever it is: on this device waiting to
 * upload, or in storage behind an address that lasts a few minutes.
 *
 * Nothing here writes a picture to the device. The addresses are kept in
 * memory only, for as long as they work, so moving the slider back and forth
 * does not ask for the same one each time.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Image, PanResponder, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { NetworkError, type ApiClient } from '@/api/client';
import { mediaAddress, type MediaAddress } from '@/features/media';
import { movePair, nearestStop, type Pose, type ProgressPhoto } from '@/features/photos';
import { useT } from '@/i18n';
import { photoFiles } from '@/lib/photo-files';
import { DEMO, useApp } from '@/state/app';
import { T, tap } from './components';
import { Icon } from './icon';
import { radius, space, TOUCH, useTheme } from './theme';

const addresses = new Map<string, MediaAddress>();

async function addressOf(api: ApiClient, mediaId: string): Promise<string | null> {
  const known = addresses.get(mediaId);
  // With a little left on it, so it does not lapse while the picture loads.
  if (known && Date.parse(known.expiresAt) - Date.now() > 30_000) return known.url;
  const fresh = await mediaAddress(api, mediaId);
  if (fresh) addresses.set(mediaId, fresh); else addresses.delete(mediaId);
  return fresh?.url ?? null;
}

type Source = { state: 'loading' | 'offline' | 'gone' | 'failed' } | { state: 'ready'; uri: string };

/** Where to load a stored file from. Tries again when the app next syncs. */
export function useMediaSource(mediaId: string | null, file: string | null = null): Source {
  const { api, sync } = useApp();
  const [source, setSource] = useState<Source>({ state: 'loading' });
  const offline = sync.offline;
  useEffect(() => {
    if (file) { setSource({ state: 'ready', uri: photoFiles.uri(file) }); return; }
    if (!mediaId || DEMO) { setSource({ state: 'gone' }); return; }
    let cancelled = false;
    const known = addresses.get(mediaId);
    if (!known) setSource({ state: 'loading' });
    addressOf(api, mediaId)
      .then((uri) => { if (!cancelled) setSource(uri ? { state: 'ready', uri } : { state: 'gone' }); })
      .catch((cause: unknown) => { if (!cancelled) setSource({ state: cause instanceof NetworkError ? 'offline' : 'failed' }); });
    return () => { cancelled = true; };
  }, [api, mediaId, file, offline]);
  return source;
}

export function PhotoView({ photo, label, style, fit = 'cover' }: {
  photo: ProgressPhoto; label: string; style?: StyleProp<ViewStyle>; fit?: 'cover' | 'contain';
}) {
  const { c } = useTheme();
  const { t } = useT();
  const source = useMediaSource(photo.mediaId, photo.file);
  const [broken, setBroken] = useState(false);
  const uri = source.state === 'ready' ? source.uri : null;
  useEffect(() => { setBroken(false); }, [uri]);

  const note = source.state === 'gone' ? t('photos.gone') : source.state === 'offline' ? t('photos.offline')
    : broken || source.state === 'failed' ? t('photos.unavailable') : null;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label}
      style={[{ aspectRatio: 3 / 4, borderRadius: radius.md, overflow: 'hidden', backgroundColor: c.fill2, alignItems: 'center', justifyContent: 'center' }, style]}>
      {DEMO && !photo.file ? <SampleFigure pose={photo.pose} />
        : uri && !broken ? (
          // Asked for afresh rather than from a cache: a deleted photo must
          // not go on being shown from one.
          <Image source={{ uri, cache: 'reload' }} resizeMode={fit} style={{ width: '100%', height: '100%' }} onError={() => {
              // Its address may simply have lapsed: the next look asks for another.
              if (photo.mediaId) addresses.delete(photo.mediaId);
              setBroken(true);
            }} />
        ) : note ? (
          <View style={{ alignItems: 'center', gap: space.xs, padding: space.sm }}>
            <Icon name={source.state === 'offline' ? 'offline' : 'photo'} size={22} color={c.label2} />
            <T variant="caption" tone="label2" align="center">{note}</T>
          </View>
        ) : <ActivityIndicator color={c.label2} accessibilityLabel={t('photos.loading')} />}
    </View>
  );
}

/** The demo's stand-in: a drawing, and labelled as one. There is no real person to show. */
function SampleFigure({ pose }: { pose: Pose }) {
  const { c } = useTheme();
  const { t } = useT();
  const skin = c.label3;
  return (
    <View style={{ width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' }}>
      <Svg width="100%" height="100%" viewBox="0 0 90 120">
        <Rect x="0" y="104" width="90" height="16" fill={c.fill} />
        {pose === 'side' ? (
          <>
            <Circle cx="46" cy="22" r="8" fill={skin} />
            <Path d="M40 32 h10 q6 10 4 24 l-2 12 l1 38 h-10 l-3 -38 q-5 -16 0 -36z" fill={skin} />
          </>
        ) : (
          <>
            <Circle cx="45" cy="22" r="8" fill={skin} />
            <Path d="M31 33 h28 q5 2 6 9 l3 26 h-6 l-5 -22 l-2 20 l3 40 h-9 l-4 -34 l-4 34 h-9 l3 -40 l-2 -20 l-5 22 h-6 l3 -26 q1 -7 6 -9z" fill={skin} />
            {pose === 'back' ? <Path d="M45 36 V62" stroke={c.fill} strokeWidth="1.5" /> : null}
          </>
        )}
      </Svg>
      <View style={{ position: 'absolute', bottom: space.xs, alignSelf: 'center' }}>
        <T variant="caption2" tone="label2" weight="600">{t('photos.sample')}</T>
      </View>
    </View>
  );
}

const THUMB = 28;

/**
 * One track, two ends: which two days are being compared. The stops are
 * evenly spaced rather than by date, so three photos in a week and one a year
 * later are all as easy to reach.
 */
export function DateSlider({ labels, pair, onChange }: {
  /** The day of each stop, as it is read out. */
  labels: string[];
  pair: readonly [number, number];
  onChange: (pair: [number, number]) => void;
}) {
  const { c } = useTheme();
  const { t, isRTL } = useT();
  const [width, setWidth] = useState(0);
  const stops = labels.length;
  const usable = Math.max(1, width - THUMB);
  const x = (stop: number) => (stops > 1 ? (stop / (stops - 1)) * usable : 0);

  // The responder is made once and reads what is current through a ref.
  const live = useRef({ pair, usable, stops, onChange, isRTL });
  live.current = { pair, usable, stops, onChange, isRTL };
  const held = useRef<{ end: 0 | 1; from: number }>({ end: 0, from: 0 });

  const slide = (end: 0 | 1, stop: number) => {
    const now = live.current;
    const next = movePair(now.pair, end, stop, now.stops);
    if (next[0] === now.pair[0] && next[1] === now.pair[1]) return;
    tap('select');
    now.onChange(next);
  };
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    // A finger on the track is moving the track, not the page under it.
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => {
      const { pair: at, usable: along, stops: n, isRTL: mirrored } = live.current;
      // A touch is measured from the left whichever way the track runs.
      const fromLeft = (e.nativeEvent.locationX - THUMB / 2) / along;
      const fraction = mirrored ? 1 - fromLeft : fromLeft;
      const place = (i: 0 | 1) => at[i] / Math.max(1, n - 1);
      const end = Math.abs(fraction - place(0)) <= Math.abs(fraction - place(1)) ? 0 : 1;
      held.current = { end, from: fraction };
      slide(end, nearestStop(fraction, n));
    },
    onPanResponderMove: (_e, g) => {
      const { usable: along, stops: n, isRTL: mirrored } = live.current;
      slide(held.current.end, nearestStop(held.current.from + (mirrored ? -g.dx : g.dx) / along, n));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  const end = (which: 0 | 1) => (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={t(which === 0 ? 'photos.sliderBefore' : 'photos.sliderAfter')}
      accessibilityValue={{ text: labels[pair[which]] }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => slide(which, pair[which] + (e.nativeEvent.actionName === 'increment' ? 1 : -1))}
      style={{ position: 'absolute', start: x(pair[which]), width: THUMB, height: THUMB, borderRadius: THUMB / 2, backgroundColor: c.tint, borderWidth: 3, borderColor: c.surface }}
    />
  );

  return (
    <View accessibilityLabel={t('photos.slider')} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={{ height: TOUCH, justifyContent: 'center' }}>
      <View style={{ marginHorizontal: THUMB / 2, height: 4, borderRadius: 2, backgroundColor: c.fill }} />
      <View style={{ position: 'absolute', start: x(pair[0]) + THUMB / 2, width: x(pair[1]) - x(pair[0]), height: 4, backgroundColor: c.tint }} />
      {labels.map((label, i) => (
        <View key={`${label}-${i}`} style={{ position: 'absolute', start: x(i) + THUMB / 2 - 3, width: 6, height: 6, borderRadius: 3, backgroundColor: i >= pair[0] && i <= pair[1] ? c.tint : c.label3 }} />
      ))}
      {end(0)}
      {end(1)}
      {/* Above the rest, so a touch's position is measured along the track and not within a thumb. */}
      <View {...pan.panHandlers} importantForAccessibility="no" style={{ position: 'absolute', start: 0, end: 0, top: 0, bottom: 0 }} />
    </View>
  );
}
