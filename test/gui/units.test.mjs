import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { hexToHsl, hslToHex, parseHex } from '../../public/colors.mjs';
import { visible, visiblePath } from '../../public/dom.mjs';
import { largest, orders, scales, unit } from '../../public/scale.mjs';
import { errorText, formatDate, formatSize, sizeText, strings } from '../../public/strings.mjs';
import { pick } from '../../public/versions.mjs';
import { comparePaths, startMock } from '../support/mock-server.mjs';

test('sizes use B, KB and MB with a dot', () => {
  assert.deepEqual([0, 1023, 1024, 1536, 1024 ** 2 - 1, 1024 ** 2, 17 * 1024 ** 2].map(formatSize),
    ['0 B', '1023 B', '1.0 KB', '1.5 KB', '1.0 MB', '1.0 MB', '17.0 MB']);
  assert.equal(formatDate(new Date(2026, 0, 5, 7, 3)), '05.01.2026 07:03');
  assert.equal(formatDate(new Date(99999999999999 * 1000)), 'data nieznana');
});

test('numerals are inflected', () => {
  assert.deepEqual([0, 1, 2, 4, 5, 12, 14, 21, 22, 104, 112, 1072].map(strings.files), ['0 plików', '1 plik', '2 pliki',
    '4 pliki', '5 plików', '12 plików', '14 plików', '21 plików', '22 pliki', '104 pliki', '112 plików', '1072 pliki']);
  assert.equal(strings.added(1), '+1 dodany');
  assert.equal(strings.removed(3), '−3 usunięte');
  assert.equal(strings.changed(5), '~5 zmienionych');
});

test('both scales start at zero and give the largest file the whole width', () => {
  const { linear, logarithmic } = scales;
  for (const scale of [linear, logarithmic]) {
    assert.equal(scale(0, 5000), 0);
    assert.equal(scale(5000, 5000), 1);
    assert.equal(scale(0, 0), 0);
  }
  assert.equal(linear(1000, 4000), 0.25);
  const step = logarithmic(2047, 2 ** 20 - 1) - logarithmic(1023, 2 ** 20 - 1);
  assert.ok(Math.abs(step - 1 / 20) < 1e-12, 'every doubling adds the same length');
});

// A file of a comparison, with its sizes in group 1 and in group 2.
const compared = (path, status, older, newer) => ({
  path, status, copies: [...older.map((size) => ({ group: 1, size })), ...newer.map((size) => ({ group: 2, size }))],
});

test('the largest size among the files', () => {
  assert.equal(largest([{ size: 3 }, { size: null }, { size: 9 }]), 9);
  assert.equal(largest([{ size: null }]), null);
  assert.equal(largest([]), null);
  assert.equal(largest([compared('a', 'changed', [20], [3]), compared('b', 'added', [], [7, 21])]), 21);
});

test('files by size: the longest bar first, equal ones as they were, unknown ones last', () => {
  const names = (order, files) => orders[order](files.map(([path, ...rest]) => (
    rest.length === 1 ? { path, size: rest[0] } : compared(path, ...rest)))).map(({ path }) => path).join('');
  const version = [['a', 5], ['b', null], ['c', 0], ['d', 700], ['e', 5], ['f', null], ['g', 1024], ['h', 5]];
  assert.equal(names('directories', version), 'abcdefgh');
  assert.equal(names('size', version), 'gdaehcbf');

  // In a comparison the largest of all copies whose size is known counts, whatever happened to the file.
  assert.equal(names('size', [
    ['a', 'same', [40], [40]], ['b', 'changed', [10], [90]], ['c', 'changed', [95], [1]], ['d', 'added', [], [92]],
    ['e', 'removed', [91], []], ['f', 'changed', [40], [40]], ['g', 'changed', [null], [5000]], ['h', 'changed', [5000], [null]],
    ['i', 'added', [], [null]], ['j', 'same', [0], [0]], ['k', 'changed', [1, 93], [2]],
  ]), 'ghckdebafji');

  assert.equal(names('size', []), '');
  const files = Object.freeze([{ path: 'a', size: 1 }, { path: 'b', size: 2 }]);
  assert.deepEqual(orders.size(files).map(({ path }) => path), ['b', 'a'], 'the list itself stays as it was');
});

test('the size of the whole repository, and what is not known about it', () => {
  const whole = (...sizes) => strings.repoSize(sizes.map(([bytes, isComplete]) => ({ bytes, isComplete })));
  assert.equal(whole([1536, true]), 'całe repo: 1.5 KB');
  assert.equal(whole([0, false]), 'całe repo: co najmniej 0 B');
  assert.equal(whole([1024 ** 2, true], [1024, false]), 'całe repo: 1.0 MB → co najmniej 1.0 KB');
  assert.equal(strings.unknownSizes(1), 'bez znanej wielkości: 1 plik, brak treści w klonie');
  assert.match(strings.unknownSizes(3), /^bez znanej wielkości: 3 pliki, /);
  assert.match(strings.unknownSizes(12), /^bez znanej wielkości: 12 plików, /);
  assert.match(strings.unknownVersions(3, 40), /^bez znanej wielkości: 3 z 40 wersji, /);
});

test('the mock server gives a version the size of its files', async (t) => {
  const mock = await startMock();
  t.after(mock.close);
  for (const repo of mock.repos.values()) {
    const { sizes } = repo.sizes();
    assert.deepEqual(sizes.map(({ sha }) => sha), repo.commits.map(({ sha }) => sha));
    for (const { sha, size } of sizes.filter((_, i) => i < 5 || i % 97 === 0 || i > 1900)) {
      const files = repo.files(sha).files.map((file) => file.size);
      assert.equal(size, files.includes(null) ? null : files.reduce((sum, bytes) => sum + bytes, 0), sha);
    }
  }
});

test('bars with an indent share one unit', () => {
  const bars = [{ indent: 0, value: 1 }, { indent: 100, value: 0.95 }, { indent: 800, value: 0.1 }, { indent: 5000, value: 0 }];
  assert.equal(unit(bars, 1000), 900 / 0.95, 'the bar that reaches furthest decides');
  assert.equal(unit(bars, 850), 500);
  assert.equal(unit(bars, 500), 0, 'never negative');
  assert.equal(unit([], 1000), 0);
  assert.equal(unit([{ indent: 0, value: 0 }], 1000), 0);
});

test('the sizes next to a name', () => {
  assert.equal(sizeText({ size: 2048 }), '2.0 KB');
  assert.equal(sizeText({ size: null }), 'brak treści');
  assert.equal(sizeText(compared('a', 'added', [], [5])), '5 B');
  assert.equal(sizeText(compared('a', 'removed', [5], [])), '5 B');
  assert.equal(sizeText(compared('a', 'same', [5], [5])), '5 B, identyczny');
  assert.equal(sizeText(compared('a', 'same', [null], [null])), 'brak treści, identyczny');
  assert.equal(sizeText(compared('a', 'changed', [5], [5])), '5 B → 5 B');
  assert.equal(sizeText(compared('a', 'changed', [null], [1024])), 'brak treści → 1.0 KB');
  // Copies in many repositories: the name goes with those that share their group.
  assert.equal(sizeText({ status: 'changed', copies: [
    { group: 1, size: 5 }, { group: 2, size: 6, name: 'north' }, { group: 2, size: null, name: 'south' },
  ] }), '5 B → 6 B north + brak treści south');
  assert.equal(sizeText({ status: 'added', copies: [{ group: 2, size: 1, name: 'north' }, { group: 2, size: 2, name: 'south' }] }), '1 B north + 2 B south');
});

test('how often a file changes, in words', () => {
  assert.equal(strings.rate([{ group: 1, changed: 1, existed: 3 }]), 'zmieniany w 33.3% commitów (1 z 3)');
  assert.equal(strings.rate([{ group: 1, changed: 1, existed: 4 }, { group: 2, changed: 0, existed: 0 }]), 'zmieniany w 25% → 0% commitów (1 z 4 → 0 z 0)');
  assert.equal(strings.rate([{ group: 2, changed: 2, existed: 4 }, { group: 2, changed: 3, existed: 3000 }]), 'zmieniany w 50% + 0.1% commitów (2 z 4 + 3 z 3000)');
  assert.deepEqual([1, 3, 5].map(strings.touchedFiles), ['1 zmieniony plik', '3 zmienione pliki', '5 zmienionych plików']);
});

test('picking versions', () => {
  assert.deepEqual(pick(['a', 'b'], 'c', false), ['c']);
  assert.deepEqual(pick(['a'], 'b', true), ['a', 'b']);
  assert.deepEqual(pick(['a', 'b'], 'c', true), ['b', 'c'], 'the third replaces the one picked earlier');
  assert.deepEqual(pick(['a', 'b'], 'a', true), ['b']);
  assert.deepEqual(pick(['a'], 'a', true), ['a'], 'the last one stays');
});

test('characters that would hide or reorder a name become visible', () => {
  assert.equal(visible('a\nb\tc\u0007'), 'a↵b⇥c<U+0007>');
  assert.equal(visible(' a b  '), ' a b␣␣');
  assert.equal(visible('\u202Etxt.exe \ud800'), '<U+202E>txt.exe <U+D800>');
  assert.equal(visible('zażółć 👨‍👩‍👧 ❤️ 1️⃣ 日本'), 'zażółć 👨‍👩‍👧 ❤️ 1️⃣ 日本');
  assert.equal(visible('pl\u00adain\u200d.txt\u00a0'), 'pl<U+00AD>ain<U+200D>.txt␣');
  assert.equal(visiblePath('a\u00a0b c '), 'a<U+00A0>b c␣');
  assert.equal(visible('a\u00a0b'), 'a\u00a0b', 'usual in a sentence');
  const start = performance.now();
  visible(`a${' '.repeat(200_000)}b`);
  assert.ok(performance.now() - start < 200, 'a long run of spaces costs nothing');
});

test('an unknown error code still has a text', () => {
  assert.equal(errorText('bad_password'), 'złe hasło');
  for (const code of ['something_new', 'constructor', undefined]) assert.equal(errorText(code), 'błąd serwera');
});

test('colours survive the way through hue, saturation and lightness', () => {
  for (const hex of ['#000000', '#ffffff', '#7d7d7d', '#4da3ff', '#3fb950', '#ff6b6b', '#cf222e', '#010203', '#ff0080']) {
    assert.equal(hslToHex(hexToHsl(hex)), hex);
  }
  assert.equal(parseHex(' 4DA3FF '), '#4da3ff');
  for (const text of ['', '#12', '#12345g', '#1234567', 'red', 'url(x)']) assert.equal(parseHex(text), null);
});

test('files of a directory come before its subdirectories', () => {
  assert.deepEqual(['b/a', 'z', 'b/c/a', 'a/x', 'b/z', 'B'].sort(comparePaths), ['B', 'z', 'a/x', 'b/a', 'b/z', 'b/c/a']);
});

test('the palette is the only place with colours, and there are no pop-ups', async () => {
  const directory = new URL('../../public/', import.meta.url);
  const names = await readdir(directory);
  assert.ok(names.includes('style.css') && names.includes('app.mjs'));
  let palettes = 0;
  for (const name of names) {
    let text = await readFile(new URL(name, directory), 'utf8');
    if (name === 'style.css') {
      text = text.replace(/\/\* The palette:.*?\/\* End of the palette\. \*\//s, () => { palettes += 1; return ''; });
      // A line of one colour: a gradient from the colour to itself.
      text = text.replace(/linear-gradient\((var\(--[\w-]+\)), \1\) 0 calc\([^;]*\) \/ var\(--start\) 1px no-repeat;/g, '$1;');
      for (const [, property, value] of text.matchAll(/([\w-]*(?:color|background|border|outline|shadow|text-decoration)[\w-]*):\s*([^;{}]+);/g)) {
        const rest = value.replace(/var\(--(?:(?:dark|light)-)?(?:bg|fg|muted|accent|current|ext[1-5]|added|removed|click|own|line)\)/g, '')
          .replace(/(?<![\w-])(?:0|-?\d+px|solid|inset|none|underline|wavy|collapse|light|dark|border-box)\b/g, '').trim();
        assert.equal(rest, '', `${name}: ${property}: ${value}`);
      }
      // Those stand for others: the first one for the colour of what can be clicked, the second one for that of a type, the
      // third one for a line under a text.
      assert.deepEqual(new Set([...text.matchAll(/--click:\s*([^;]+);/g)].map(([, value]) => value)), new Set(['var(--accent)', 'var(--current)']));
      assert.doesNotMatch(text, /--own:/);
      assert.deepEqual(new Set([...text.matchAll(/--line:\s*([^;]+);/g)].map(([, value]) => value)), new Set(['underline', 'none']));
      assert.doesNotMatch(text, /opacity|filter:|blend|gradient|animation|transition|color-mix/);
    }
    for (const [, value] of text.matchAll(/'--own', ([^;]+)\);/g)) assert.equal(value, '`var(--${color})`', name);
    assert.doesNotMatch(text, /#[0-9a-f]{3,8}\b(?!=)/i, name);
    assert.doesNotMatch(text, /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/, name);
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\balert\(|\bconfirm\(|\bprompt\(|showModal|<dialog|<select|\btitle=|type: 'color'|style=/, name);
  }
  assert.equal(palettes, 1);
});
