import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  openGarden, openGardenComparison, pickOption, readPixels, rowPlace, setUp, together, THEMES, versions, waitForFiles, WIDTHS,
} from './browser.mjs';

const shared = setUp();

const DEFAULTS = {
  dark: ['#000000', '#e8e8e8', '#7d7d7d', '#4da3ff', '#dccb14', '#d54e03', '#b73ed7', '#d3bbff', '#3fb950', '#ff6b6b'],
  light: ['#ffffff', '#1a1a1a', '#707070', '#0b62c4', '#819500', '#832d00', '#741e83', '#957dda', '#1a7f37', '#cf222e'],
};
const ROLES = ['bg', 'fg', 'muted', 'accent', 'ext2', 'ext3', 'ext4', 'ext5', 'added', 'removed'];
// Unusual colours: whatever does not follow the palette shows up at once.
const CUSTOM = {
  dark: ['#102030', '#fff0a0', '#a07050', '#ff00ff', '#123456', '#654321', '#ab00cd', '#00dcba', '#00ffcc', '#ff8800'],
  light: ['#f0ffe0', '#301050', '#907060', '#008080', '#456789', '#987654', '#bada55', '#c0ffee', '#5050ff', '#aa0055'],
};
const rgb = (hex) => `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`;
const storage = (theme) => ({
  theme,
  colors: Object.fromEntries(THEMES.flatMap((name) => ROLES.map((role, i) => [`--${name}-${role}`, CUSTOM[name][i]]))),
});

// With the letters taken away, no blended pixel is allowed: returns the colours of a screenshot.
async function coloursWithoutText(page) {
  await page.evaluate(async () => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`*, *::selection { color: transparent !important; -webkit-text-fill-color: transparent !important;
      text-decoration: none !important; }`);
    document.adoptedStyleSheets = [sheet];
    // A smoothed letter can leave a trace just outside its own box, so the whole page is painted again.
    const root = document.documentElement;
    const frames = () => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
    root.style.backgroundColor = 'red';
    await frames();
    root.style.removeProperty('background-color');
    await frames();
  });
  const { pixels } = await readPixels(page);
  await page.evaluate(() => { document.adoptedStyleSheets = []; });
  return [...new Set(pixels)].map((pixel) => `#${pixel.toString(16).padStart(6, '0')}`);
}

together('palette', () => {
  for (const theme of THEMES) {
    for (const [kind, palette] of Object.entries({ default: DEFAULTS, custom: CUSTOM })) {
      test(`only the palette is on the screen: ${theme}, ${kind} colours`, async (t) => {
        const { page } = await shared.open(t, {
          theme, width: kind === 'default' ? WIDTHS[0] : WIDTHS[1], storage: kind === 'custom' ? storage(theme) : undefined,
        });
        const [bg, fg, muted, accent, ext2, ext3, ext4, ext5, added, removed] = palette[theme];
        const extensions = [accent, ext2, ext3, ext4, ext5, muted];
        const check = async (state, expected, allowed) => {
          const colours = await coloursWithoutText(page);
          assert.deepEqual(colours.filter((colour) => !allowed.includes(colour)), [], state);
          for (const colour of expected) assert.ok(colours.includes(colour), `${state}: ${colour} is missing`);
        };

        await waitForFiles(page, /./);
        await versions(page).nth(1).hover();
        await check('a version pointed at', [bg, fg, ...extensions], palette[theme]);
        await page.locator('.file').nth(20).hover();
        await check('a file pointed at', [bg, fg, ...extensions], palette[theme]);
        await pickOption(page, 'nazwy');
        await check('names', [bg, ...extensions], palette[theme]);

        await versions(page).nth(250).locator('.check').click();
        await waitForFiles(page, '→');
        await page.keyboard.press('ArrowDown'); // focus on a row
        await check('comparison, names', [bg, ...extensions, added, removed], palette[theme]);
        await pickOption(page, 'paski');
        await check('comparison', [bg, ...extensions, added, removed], palette[theme]);

        // The settings also show the colours of the other theme, in their swatches.
        const both = [...palette.dark, ...palette.light];
        await page.getByText('kolory', { exact: true }).click();
        await page.locator('.swatch').nth(4).click();
        await page.locator('.color input').nth(1).fill('#zz');
        await check('colours', both, both);

        await page.locator('.files').focus();
        await page.keyboard.press('Control+a');
        await page.locator('.versions').evaluate((element) => { element.scrollTop = 500; });
        await check('selected text', [accent], both);
      });
    }

    for (const [kind, palette] of Object.entries({ default: DEFAULTS, custom: CUSTOM })) {
      test(`picked files keep to the palette: ${theme}, ${kind} colours`, async (t) => {
        const { page, files } = await openGarden(shared, t, { theme, width: 900, storage: kind === 'custom' ? storage(theme) : undefined });
        const [bg, fg, muted, accent] = palette[theme];
        const check = async (state, expected) => {
          const colours = await coloursWithoutText(page);
          assert.deepEqual(colours.filter((colour) => !palette[theme].includes(colour)), [], state);
          for (const colour of expected) assert.ok(colours.includes(colour), `${state}: ${colour} is missing`);
        };
        // Ten files, one with a very long name: the field scrolls both ways.
        await page.locator('.file').evaluateAll((rows) => rows.slice(0, 10).forEach((row) => row.click()));
        const field = page.locator('.selection textarea');
        assert.ok(await field.evaluate((area) => area.scrollWidth > area.clientWidth && area.scrollHeight > area.clientHeight));
        await check('bars', [bg, fg, muted]);
        const parts = () => page.locator('.file').evaluateAll((rows) => rows.map((row) => (
          [...row.querySelectorAll('.part')].flatMap((part) => ['', '::after'].map((box) => getComputedStyle(part, box).backgroundColor)))));
        (await parts()).forEach(([colour], index) => {
          if (files[index].size !== null) assert.equal(colour === rgb(fg), index < 10, files[index].path);
        });

        const style = await field.evaluate((area) => {
          const { color, backgroundColor, fontFamily } = getComputedStyle(area);
          const { color: caption, borderTopColor } = getComputedStyle(area.parentElement.firstChild);
          return { color, backgroundColor, isMono: /monospace/.test(fontFamily), caption, borderTopColor, line: getComputedStyle(area.parentElement).borderTopColor };
        });
        assert.deepEqual(style, { color: rgb(fg), backgroundColor: rgb(bg), isMono: true, caption: rgb(muted), borderTopColor: rgb(muted), line: rgb(muted) });

        await field.focus();
        await page.keyboard.press('Control+a');
        await check('marked text', [bg, fg, muted, accent]);
        await page.locator('.selection button').first().focus();
        await page.keyboard.press('Tab');
        await check('a button with the focus', [bg, fg, muted, accent]);
        await pickOption(page, 'nazwy');
        await check('names', [bg, fg, muted]);
        (await parts()).forEach((colours, index) => {
          for (const colour of colours) assert.equal(colour === rgb(fg), index < 10, `${files[index].path}: the frame and its right wall`);
        });
      });
    }

    test(`picked rows on the screen: ${theme}`, async (t) => {
      const { page, indexOf } = await openGardenComparison(shared, t, { theme });
      const names = ['grows.txt', 'empty.txt', 'README.md']; // a difference, no bar, no change
      for (const name of names) {
        const { x, y } = await rowPlace(page, indexOf(name));
        await page.mouse.click(x + 300, y);
      }
      await page.mouse.move(100, 500);
      const { x, y } = await page.locator('.files').boundingBox();
      const { width, pixels } = await readPixels(page, { x, y, width: 1000, height: 18 * 6 });
      const [bg, fg] = DEFAULTS[theme];
      const row = (name, line) => Array.from({ length: 1000 }, (_, column) => `#${pixels[(indexOf(name) * 6 + line) * width + column].toString(16).padStart(6, '0')}`);
      const line = [fg, ...Array(9).fill(bg)];
      assert.deepEqual(row('empty.txt', 2).slice(0, 10), line, 'a line stands for a file without a bar');
      assert.deepEqual(row('README.md', 0).slice(0, 10), line);
      assert.equal(row('README.md', 2)[5], fg);
      const parts = await page.locator('.file').nth(indexOf('grows.txt')).locator('.part').count();
      assert.equal(parts, 2);
      assert.deepEqual([...new Set(row('grows.txt', 2))].sort(), [bg, fg].sort(), 'both parts have the colour of texts');
      assert.ok(!row('shrinks.txt', 2).includes(fg), 'others keep their colours');
    });

    test(`the password form keeps to the palette: ${theme}`, async (t) => {
      const { page } = await shared.open(t, { theme, logIn: false });
      await page.locator('input[type=password]').waitFor();
      const colours = await coloursWithoutText(page);
      assert.deepEqual(colours.filter((colour) => !DEFAULTS[theme].includes(colour)), []);
      const caret = await page.locator('input[type=password]').evaluate((input) => getComputedStyle(input).caretColor);
      assert.equal(caret, theme === 'dark' ? 'rgb(77, 163, 255)' : 'rgb(11, 98, 196)');
    });
  }

  for (const theme of THEMES) {
    test(`colours of texts: ${theme}`, async (t) => {
      const { page } = await shared.open(t, { theme, view: 'names', address: '#repo=garden' });
      await waitForFiles(page, 'Hostile');
      await versions(page).nth(3).locator('.check').click();
      await waitForFiles(page, '→');
      await page.getByText('wszystkie', { exact: true }).click();
      const colours = Object.fromEntries(ROLES.map((role, index) => [role, rgb(DEFAULTS[theme][index])]));
      const expected = {
        '.facts .added': 'added', '.facts .removed': 'removed', '.facts .changed': 'accent',
        '.sign.added': 'added', '.sign.removed': 'removed', '.sign.changed': 'accent',
        '.directory': 'muted', '.unknown': 'muted', '.base': 'fg', '.details': 'muted',
        '.version[aria-selected=true] .subject': 'accent', '.version[aria-selected=false] .subject': 'fg',
        '.repos [aria-pressed=true]': 'accent', '.repos [aria-pressed=false]': 'muted',
      };
      for (const [selector, role] of Object.entries(expected)) {
        const found = await page.locator(selector).first().evaluate((element) => getComputedStyle(element).color);
        assert.equal(found, colours[role], selector);
      }
      const used = await page.evaluate(() => [...new Set([...document.querySelectorAll('body, body *')]
        .map((element) => getComputedStyle(element).color))]);
      assert.deepEqual(used.filter((colour) => !Object.values(colours).includes(colour)), []);
      assert.match(await page.locator('.base').first().evaluate((name) => getComputedStyle(name).fontFamily), /monospace/);
    });
  }

  test('a colour chosen in another tab is not lost', async (t) => {
    const { mock, page } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    const other = await page.context().newPage();
    await other.goto(`${mock.url}/#repo=garden`);
    await waitForFiles(other, 'Hostile');
    await page.getByText('kolory', { exact: true }).click();
    await page.getByLabel('akcent, .txt, motyw ciemny').and(page.locator('input')).fill('#ff00ff');
    await other.waitForFunction(() => document.documentElement.style.getPropertyValue('--dark-accent') === '#ff00ff');
    await other.locator('.settings').getByText('jasny').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('git-visualisations')));
    assert.deepEqual(saved, { theme: 'light', colors: { '--dark-accent': '#ff00ff' } });
  });

  test('changing colours: fields, sliders, wrong values, restoring', async (t) => {
    const { page, problems } = await shared.open(t);
    await waitForFiles(page, /./);
    const root = (name) => page.evaluate((variable) => getComputedStyle(document.documentElement).getPropertyValue(variable).trim(), name);
    const field = (label) => page.getByLabel(label, { exact: true }).and(page.locator('input'));
    const swatch = (label) => page.getByLabel(label, { exact: true }).and(page.locator('button'));

    assert.equal(await page.locator('input[type=range]').count(), 0);
    const listTop = await page.locator('.versions').evaluate((list) => list.getBoundingClientRect().top);
    await page.getByText('kolory', { exact: true }).click();
    const [settings, list] = await page.evaluate(() => ['.colors', '.versions'].map((name) => document.querySelector(name).getBoundingClientRect().toJSON()));
    assert.ok(list.bottom <= settings.top && list.top === listTop, 'the settings push the list, not cover it');
    assert.equal(await page.locator('.colors .swatch').count(), 20);

    await field('akcent, .txt, motyw ciemny').fill('#ff00ff');
    assert.equal(await root('--accent'), '#ff00ff');
    assert.equal(await page.locator('.part.accent').first().evaluate((bar) => getComputedStyle(bar).backgroundColor), 'rgb(255, 0, 255)');
    await field('akcent, .txt, motyw jasny').fill('#00ff00');
    assert.equal(await root('--accent'), '#ff00ff', 'the other theme changes on its own');

    await field('akcent, .txt, motyw ciemny').fill('#ff00f');
    assert.equal(await field('akcent, .txt, motyw ciemny').getAttribute('aria-invalid'), 'true');
    assert.equal(await root('--accent'), '#ff00ff', 'a wrong value changes nothing');
    const border = () => field('akcent, .txt, motyw ciemny').evaluate((input) => getComputedStyle(input).borderTopColor);
    assert.equal(await border(), 'rgb(255, 107, 107)', 'a wrong value is marked');
    await field('akcent, .txt, motyw ciemny').fill('#ff00ff');
    assert.equal(await border(), 'rgb(125, 125, 125)');

    await swatch('dodane, motyw ciemny').click();
    assert.equal(await page.locator('input[type=range]').count(), 3);
    await page.getByLabel('odcień: dodane, motyw ciemny').fill('0');
    const reddish = await field('dodane, motyw ciemny').inputValue();
    assert.match(reddish, /^#[0-9a-f]{6}$/);
    assert.equal(await root('--added'), reddish);
    await page.getByLabel('jasność: dodane, motyw ciemny').fill('0');
    assert.equal(await root('--added'), '#000000');
    await page.getByLabel('jasność: dodane, motyw ciemny').fill('60');
    assert.notEqual(await root('--added'), '#999999', 'hue and saturation survive black');
    await field('dodane, motyw ciemny').fill('#0000ff');
    assert.equal(await page.getByLabel('odcień: dodane, motyw ciemny').inputValue(), '240');
    await swatch('dodane, motyw ciemny').click();
    assert.equal(await page.locator('input[type=range]').count(), 0);

    await page.reload();
    await waitForFiles(page, /./);
    assert.equal(await root('--accent'), '#ff00ff', 'remembered');
    await page.locator('.settings').getByText('jasny').click();
    assert.equal(await root('--accent'), '#00ff00');
    await page.reload();
    await waitForFiles(page, /./);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light', 'the chosen theme wins over the system');

    await page.getByText('kolory', { exact: true }).click();
    await page.getByText('przywróć domyślne').click();
    assert.equal(await root('--accent'), '#0b62c4');
    assert.equal(await field('akcent, .txt, motyw ciemny').inputValue(), '#4da3ff');
    assert.deepEqual(problems, []);
  });

  test('colours are named after the extensions they stand for, and old choices survive', async (t) => {
    const saved = { theme: 'dark', colors: { '--dark-accent': '#ff00ff', '--dark-added': '#00ffff' } }; // from six colours
    const long = 'long'.repeat(30);
    const { mock, page, problems } = await shared.open(t, {
      storage: saved, prepare: (server) => { server.extensions = ['txt', '<b>', 'css', long]; },
    });
    await waitForFiles(page, /./);
    await page.getByText('kolory', { exact: true }).click();
    assert.deepEqual(await page.locator('.color:not(.heading) > span').allInnerTexts(), ['tło', 'tekst', 'przygaszony',
      'akcent, .txt', '.<b>', '.css', `.${long}`, 'rozszerzenie 5', 'dodane', 'usunięte']);
    const columns = await page.locator('.color:not(.heading)').evaluateAll((rows) => rows.map((row) => row.lastChild.getBoundingClientRect().right));
    assert.deepEqual(new Set(columns), new Set([columns[0]]), 'a long extension does not push the fields away');
    const values = await page.locator('.color input').evaluateAll((inputs) => inputs.map((input) => input.value));
    const dark = values.filter((_, index) => index % 2 === 0);
    assert.deepEqual(dark, DEFAULTS.dark.with(3, '#ff00ff').with(8, '#00ffff'));
    await page.getByLabel('.css, motyw ciemny', { exact: true }).and(page.locator('input')).fill('#010203');
    assert.equal(await page.locator('.files .part.ext3').first().evaluate((bar) => getComputedStyle(bar).backgroundColor), 'rgb(1, 2, 3)');
    assert.equal(mock.requests.filter((request) => request.endsWith('/extensions')).length, 1);
    assert.deepEqual(problems, []);
  });

  test('damaged storage and a change of the system theme', async (t) => {
    const { page, problems } = await shared.open(t, { storage: { theme: 'pink', colors: { '--dark-bg': 'url(x)', '--dark-fg': 5 } } });
    await waitForFiles(page, /./);
    const background = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    assert.equal(await background(), 'rgb(0, 0, 0)');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.locator('.settings [aria-pressed=true]').getByText('jasny').waitFor();
    assert.equal(await background(), 'rgb(255, 255, 255)');
    assert.deepEqual(problems, []);
  });
});
