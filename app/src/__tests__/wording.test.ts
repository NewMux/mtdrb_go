/**
 * Nothing a trainer reads is written in one language only.
 *
 * Reads the source rather than running it: an English sentence typed into a
 * screen looks right to whoever typed it, and only an Arabic reader ever finds
 * out. So every string and every piece of JSX text that looks like words has to
 * come from the dictionary, or be named below with the reason it does not.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import ts from 'typescript';

const APP = join(__dirname, '../..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return /^(__tests__|i18n|db|demo)$/.test(name) ? [] : sources(path);
    return /\.tsx?$/.test(name) && !/\.d\.ts$/.test(name) ? [path] : [];
  });
}

const FILES = [...sources(join(APP, 'app')), ...sources(join(APP, 'src'))];

/** Names that are the same in both languages. */
const NAMES = new Set(['RPE', 'WhatsApp', 'CoachPulse']);

/** Words in a file that no one reads on a screen, or that are data with a translation of their own. */
const ALLOWED: Record<string, RegExp> = {
  // Stored names; `i18n/library.ts` has their Arabic and library.test.ts checks it.
  'src/features/library.ts': /./,
  'src/features/goals.ts': /^(Back Squat|Bench Press|Conventional Deadlift|Overhead Press|Hip Thrust|Pull-Up|Front Squat)$/,
  // IANA zone names; `i18n/zones.ts` has the cities.
  'src/features/timezones.ts': /^[A-Z][a-z]+\/[\w/]+$/,
  'src/lib/locale.ts': /^[A-Z][a-z]+\/[\w/]+$/,
  // Product names, from a user-agent string.
  'src/features/devices.ts': /^(Android|Windows|Linux|Edge|Opera|Firefox|Chrome|Safari)$/,
  // Headers, and errors for the log: describeError() says them on screen.
  'src/api/client.ts': /^(ApiError|NetworkError|network request failed|request failed with .*|text\/csv, application\/json|Content-Type|Idempotency-Key|Authorization|Bearer .*)$/,
  'src/api/describe.ts': /^Error$/,
  // For the log, beside the sentence the trainer is shown.
  'src/state/notice.tsx': /^(failed:|could not read:)$/,
  'src/ui/screen.tsx': /^a screen crashed:$/,
  'src/features/media.ts': /^ImageError$/,
  'app/_layout.tsx': /^failed:$/,
  'src/lib/attempt.ts': /^AbortError$/,
  'src/lib/direction.ts': /^layout direction changed$/,
  'src/lib/photo-files.web.ts': /^the photo could not be read$/,
  'src/state/app.tsx': /^(useApp must be used.*|failed:)/,
  'src/sync/engine.ts': /^the server refused this operation$/,
  'src/lib/send-message.ts': /^sms:/,
  'src/ui/theme.ts': /(sans-serif|monospace|Menlo)/,
};

const SQL = /\b(SELECT|INSERT|UPDATE \w+|DELETE|FROM|WHERE|ORDER BY|CREATE|JOIN|LIMIT|AND|VALUES|ON CONFLICT|coalesce)\b/;

const readsAsWords = (text: string) =>
  /[A-Za-z]{2,}/.test(text) && !SQL.test(text)
  && (/^\s*[A-Z][a-z]/.test(text) || /[a-z]{2,}[,.]? [A-Za-z]/.test(text));

/** Every string in a source file that looks like it was written for a person. */
function englishIn(code: string, name: string): string[] {
  const src = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isJsxText(node)) {
      if (/[A-Za-z]/.test(node.text)) found.push(node.text.trim());
    } else if (ts.isStringLiteralLike(node)) {
      if (readsAsWords(node.text)) found.push(node.text);
    } else if (ts.isTemplateExpression(node)) {
      const text = node.head.text + node.templateSpans.map((s) => `…${s.literal.text}`).join('');
      if (/[A-Za-z]{2,}/.test(text) && (readsAsWords(text) || (!SQL.test(text) && /(^| )[a-z]+ …|… [a-z]/.test(text)))) found.push(text);
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return found;
}

describe('the words on screen', () => {
  it('come from the dictionary, never from the code', () => {
    const loose = FILES.flatMap((path) => {
      const file = relative(APP, path);
      return englishIn(readFileSync(path, 'utf8'), path)
        .filter((text) => !NAMES.has(text) && !ALLOWED[file]?.test(text))
        .map((text) => `${file}: ${text}`);
    });
    expect(loose).toEqual([]);
  });

  it('would be caught if they were not', () => {
    expect(englishIn('<T>Hello</T>', 'a.tsx')).toEqual(['Hello']);
    expect(englishIn('<Button label="Save" />', 'a.tsx')).toEqual(['Save']);
    expect(englishIn('const a = `${n} left to pay`;', 'a.ts')).toEqual(['… left to pay']);
    expect(englishIn("t('common.save'); router.push('/client/new');", 'a.ts')).toEqual([]);
  });
});

describe('the layout', () => {
  // `left` stays left when the page turns round; `start` does not. The two
  // exceptions say so: theme.ts and `T` work out which edge a platform means.
  const EDGE = /^(left|right|(margin|padding)(Left|Right)|border(TopLeft|TopRight|BottomLeft|BottomRight|Left|Right)\w*)$/;
  const DECIDES = new Set(['src/ui/theme.ts', 'src/ui/components.tsx']);

  it('is written from start to end, never from left to right', () => {
    const fixed = FILES.flatMap((path) => {
      const file = relative(APP, path);
      const src = ts.createSourceFile(file, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const found: string[] = [];
      const visit = (node: ts.Node) => {
        if (ts.isPropertyAssignment(node)) {
          const name = node.name.getText(src);
          const value = node.initializer.getText(src);
          // `left: p.creditsRemaining` is a count, not an edge.
          const edge = EDGE.test(name) && !/^\w+\.credits/.test(value);
          const aligned = name === 'textAlign' && /'(left|right)'/.test(value) && !DECIDES.has(file);
          if (edge || aligned || value === "'row-reverse'") found.push(`${file}: ${name}: ${value}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(src);
      return found;
    });
    expect(fixed).toEqual([]);
  });

  it('never formats a date or a number in the device language', () => {
    const device = FILES.filter((path) => /\.toLocale(Date|Time)?String\((\)|undefined)/.test(readFileSync(path, 'utf8')));
    expect(device.map((path) => relative(APP, path))).toEqual([]);
  });
});
