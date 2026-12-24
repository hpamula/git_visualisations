import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { hexToHsl, hslToHex, parseHex } from '../../public/colors.mjs';
import { visible, visiblePath } from '../../public/dom.mjs';
import { largest, parts, scales, unit } from '../../public/scale.mjs';
import { errorText, formatDate, formatSize, sizeText, strings } from '../../public/strings.mjs';
import { pick } from '../../public/versions.mjs';
import { comparePaths } from '../support/mock-server.mjs';

test('sizes use B, KB and MB with a comma', () => {
  assert.deepEqual([0, 1023, 1024, 1536, 1024 ** 2 - 1, 1024 ** 2, 17 * 1024 ** 2].map(formatSize),
    ['0 B', '1023 B', '1,0 KB', '1,5 KB', '1,0 MB', '1,0 MB', '17,0 MB']);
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

test('the bar of a file in one version and in a comparison', () => {
  assert.deepEqual(parts({ size: 10 }, 'ext5'), [{ role: 'ext5', from: 0, to: 10 }]);
  assert.equal(parts({ size: null }), null);
  const compare = (status, fromSize, toSize) => parts({ status, fromSize, toSize }, 'ext2');
  assert.deepEqual(compare('added', null, 5), [{ role: 'added', from: 0, to: 5 }]);
  assert.deepEqual(compare('removed', 5, null), [{ role: 'removed', from: 0, to: 5 }]);
  assert.deepEqual(compare('same', 5, 5), [{ role: 'ext2', from: 0, to: 5 }]);
  assert.deepEqual(compare('changed', 5, 5), [{ role: 'ext2', from: 0, to: 5 }]);
  assert.deepEqual(compare('changed', 5, 8), [{ role: 'ext2', from: 0, to: 5 }, { role: 'added', from: 5, to: 8 }]);
  assert.deepEqual(compare('changed', 8, 5), [{ role: 'ext2', from: 0, to: 5 }, { role: 'removed', from: 5, to: 8 }]);
  for (const unknown of [compare('added', null, null), compare('changed', null, 5), compare('changed', 5, null)]) {
    assert.equal(unknown, null);
  }
  assert.equal(largest([{ size: 3 }, { size: null }, { size: 9 }]), 9);
  assert.equal(largest([{ size: null }]), null);
  assert.equal(largest([{ status: 'changed', fromSize: 20, toSize: 3 }]), 20);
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
  assert.equal(sizeText({ size: 2048 }), '2,0 KB');
  assert.equal(sizeText({ size: null }), 'brak treści');
  assert.equal(sizeText({ status: 'added', fromSize: null, toSize: 5 }), '5 B');
  assert.equal(sizeText({ status: 'removed', fromSize: 5, toSize: null }), '5 B');
  assert.equal(sizeText({ status: 'same', fromSize: 5, toSize: 5 }), '5 B');
  assert.equal(sizeText({ status: 'changed', fromSize: 5, toSize: 5 }), '5 B → 5 B');
  assert.equal(sizeText({ status: 'changed', fromSize: null, toSize: 1024 }), 'brak treści → 1,0 KB');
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
      for (const [, property, value] of text.matchAll(/([\w-]*(?:color|background|border|outline|shadow|text-decoration)[\w-]*):\s*([^;{}]+);/g)) {
        const rest = value.replace(/var\(--(?:(?:dark|light)-)?(?:bg|fg|muted|accent|ext[2-5]|added|removed)\)/g, '')
          .replace(/(?<![\w-])(?:0|-?\d+px|solid|inset|none|underline|wavy|collapse|light|dark|border-box)\b/g, '').trim();
        assert.equal(rest, '', `${name}: ${property}: ${value}`);
      }
      assert.doesNotMatch(text, /opacity|filter:|blend|gradient|animation|transition|color-mix/);
    }
    assert.doesNotMatch(text, /#[0-9a-f]{3,8}\b(?!=)/i, name);
    assert.doesNotMatch(text, /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/, name);
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\balert\(|\bconfirm\(|\bprompt\(|showModal|<dialog|<select|\btitle=|type: 'color'|style=/, name);
  }
  assert.equal(palettes, 1);
});
