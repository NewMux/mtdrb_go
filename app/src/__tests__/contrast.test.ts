/**
 * Every colour a word is written in, against what it is written on.
 *
 * 4.5:1 is WCAG AA for body text, and a gym floor under strip lights or a
 * phone in the sun needs all of it.
 */

jest.mock('react-native', () => ({
  I18nManager: { isRTL: false }, Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios ?? o.default },
  StyleSheet: { create: (s: unknown) => s }, useColorScheme: () => 'light',
}));

import { palettes, wash, type Hue } from '@/ui/theme';

type RGB = [number, number, number];

function parse(colour: string): { rgb: RGB; alpha: number } {
  if (colour.startsWith('#')) {
    const n = parseInt(colour.slice(1), 16);
    return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: 1 };
  }
  const [r, g, b, a] = colour.match(/[\d.]+/g)!.map(Number);
  return { rgb: [r!, g!, b!], alpha: a ?? 1 };
}
/** `top` as it looks lying on an opaque `under`. */
function over(top: string, under: RGB): RGB {
  const { rgb, alpha } = parse(top);
  return rgb.map((v, i) => v * alpha + under[i]! * (1 - alpha)) as RGB;
}
function luminance(rgb: RGB): number {
  const [r, g, b] = rgb.map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(text: string, on: RGB): number {
  const [a, b] = [luminance(over(text, on)), luminance(on)].sort((x, y) => y - x);
  return (a! + 0.05) / (b! + 0.05);
}

describe.each(['light', 'dark'] as const)('%s', (scheme) => {
  const c = palettes[scheme];
  const pages = { bg: c.bg, surface: c.surface, surface2: c.surface2 };
  const hues = Object.keys(c.ink) as Hue[];

  it('reads secondary text on every background', () => {
    for (const [name, page] of Object.entries(pages)) {
      expect([name, contrast(c.label2, parse(page).rgb) >= 4.5]).toEqual([name, true]);
      expect([name, 'fill2', contrast(c.label2, over(c.fill2, parse(page).rgb)) >= 4.5]).toEqual([name, 'fill2', true]);
    }
  });

  it.each(hues)('reads %s words on the page, on a card, and on a wash of itself', (hue) => {
    for (const page of [c.bg, c.surface]) {
      const plain = parse(page).rgb;
      expect(contrast(c.ink[hue], plain)).toBeGreaterThanOrEqual(4.5);
      // The strongest wash words are set on: a tag, a tinted button (0.16 light).
      expect(contrast(c.ink[hue], over(wash(c[hue], 0.16), plain))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(hues)('reads white on solid %s', (hue) => {
    expect(contrast('#FFFFFF', parse(c.solid[hue]).rgb)).toBeGreaterThanOrEqual(4.5);
  });
});
