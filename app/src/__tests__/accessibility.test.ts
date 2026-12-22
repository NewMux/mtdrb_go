/**
 * What a screen reader and a shaky thumb need from every screen.
 *
 * Reads the source, as wording.test.ts does: a button with no name works
 * perfectly for whoever wrote it, and only a VoiceOver user ever finds out.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import ts from 'typescript';

const APP = join(__dirname, '../..');

function screens(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : screens(path);
    return name.endsWith('.tsx') ? [path] : [];
  });
}

const FILES = [...screens(join(APP, 'app')), ...screens(join(APP, 'src'))].map((path) => ({
  file: relative(APP, path), code: readFileSync(path, 'utf8'),
}));

type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

/** Calls `see` with every JSX tag in a file, and the element it opens. */
function eachTag(code: string, see: (tag: Tag, src: ts.SourceFile, whole: ts.Node) => void) {
  const src = ts.createSourceFile('a.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const visit = (node: ts.Node) => {
    if (ts.isJsxSelfClosingElement(node)) see(node, src, node);
    if (ts.isJsxElement(node)) see(node.openingElement, src, node);
    ts.forEachChild(node, visit);
  };
  visit(src);
}

function prop(tag: Tag, name: string): string | null {
  const found = tag.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText() === name);
  return found ? found.getText() : null;
}
const at = (tag: Tag, src: ts.SourceFile) => src.getLineAndCharacterOfPosition(tag.getStart(src)).line + 1;

/** Every rule a tag breaks, as "line: what is wrong". */
function problems(code: string): string[] {
  const out: string[] = [];
  eachTag(code, (tag, src, whole) => {
    const name = tag.tagName.getText(src);
    const say = (what: string) => out.push(`${at(tag, src)}: ${what}`);
    if (name === 'Pressable') {
      // Taken out of the reader's way on purpose.
      if (prop(tag, 'accessible') === 'accessible={false}') return;
      if (!prop(tag, 'accessibilityRole')) say('a Pressable with no accessibilityRole');
      if (!prop(tag, 'accessibilityLabel') && !/<(T|Text)\b/.test(whole.getText(src))) say('a Pressable with no name');
    }
    if (name === 'TextInput') {
      if (!prop(tag, 'accessibilityLabel')) say('a TextInput with no accessibilityLabel');
      if (!prop(tag, 'maxFontSizeMultiplier')) say('a TextInput that grows past the layout (MAX_TEXT_SCALE)');
    }
    if (name === 'Switch' && !prop(tag, 'accessibilityLabel')) say('a Switch with no accessibilityLabel');
    if (name === 'IconButton' && !prop(tag, 'label')) say('an IconButton with no label');
    // A row that can be pressed is one element to a reader, so a button
    // inside it cannot be reached. `action` puts it beside the row instead.
    if (name === 'ListRow' && prop(tag, 'onPress') && /\bonPress=|<IconButton|<Button/.test(prop(tag, 'trailing') ?? '')) {
      say('a button inside a pressable ListRow (use `action`)');
    }
    if (prop(tag, 'hitSlop')) say('hitSlop, which the web build ignores: make the target itself 44 pt');
  });
  return out;
}

describe('every control', () => {
  it('has a role and a name, and can be reached', () => {
    expect(FILES.flatMap(({ file, code }) => problems(code).map((p) => `${file}:${p}`))).toEqual([]);
  });

  it('would be caught if it had not', () => {
    expect(problems('<Pressable onPress={a}><Icon name="x" /></Pressable>')).toHaveLength(2);
    expect(problems('<Pressable accessibilityRole="button"><T>{label}</T></Pressable>')).toEqual([]);
    expect(problems('<ListRow onPress={a} trailing={<IconButton label={b} onPress={c} />} />')).toHaveLength(1);
    expect(problems('<ListRow onPress={a} action={<IconButton label={b} onPress={c} />} />')).toEqual([]);
    expect(problems('<TextInput value={v} />')).toHaveLength(2);
  });
});

/**
 * Work started and forgotten: `void save().then(next)` loses the failure, and
 * the trainer sees a button that did nothing. It goes through useAttempt.
 */
function unheard(code: string): string[] {
  const src = ts.createSourceFile('a.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isVoidExpression(node) && ts.isCallExpression(node.expression) && ts.isPropertyAccessExpression(node.expression.expression)) {
      const { expression: on, name } = node.expression.expression;
      const lost = (name.text === 'then' && node.expression.arguments.length < 2) || ['Share', 'Linking', 'Clipboard'].includes(on.getText(src));
      if (lost) out.push(`${src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1}: ${node.getText(src).slice(0, 60)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return out;
}

describe('a press that fails', () => {
  it('is never started and forgotten', () => {
    expect(FILES.flatMap(({ file, code }) => unheard(code).map((p) => `${file}:${p}`))).toEqual([]);
  });

  it('would be caught if it were', () => {
    expect(unheard('void flush().then(() => go())')).toHaveLength(1);
    expect(unheard('void Share.share({ message })')).toHaveLength(1);
    expect(unheard('void attempt(() => Share.share({ message }))')).toEqual([]);
    expect(unheard('void load().then(show, () => undefined); void load().then(show).catch(log)')).toEqual([]);
  });
});

describe('every screen', () => {
  it('gives a header button the same inset, on either side', () => {
    const bare = FILES.flatMap(({ file, code }) => [...code.matchAll(/headerRight: \(\) => \(?\s*<(\w+)/g)]
      .filter((m) => m[1] !== 'HeaderSide').map((m) => `${file}: ${m[1]}`));
    expect(bare).toEqual([]);
    expect(FILES.some(({ code }) => code.includes('headerRight: () =>'))).toBe(true);
  });

  it('catches its own crash, tabs included', () => {
    const tabs = FILES.filter(({ file }) => file.startsWith('app/(tabs)/') && !file.endsWith('_layout.tsx'));
    expect(tabs.length).toBeGreaterThan(3);
    expect(tabs.filter(({ code }) => !/export default inTab\(/.test(code)).map(({ file }) => file)).toEqual([]);
    const root = FILES.find(({ file }) => file === 'app/_layout.tsx')!.code;
    expect(root).toMatch(/export function ErrorBoundary/);
    expect(root).toContain('<ScreenFrame>');
  });
});
