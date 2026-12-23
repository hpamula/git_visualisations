import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setUp, together, THEMES, versions, waitForFiles, WIDTHS } from './browser.mjs';

const shared = setUp();

const DEFAULTS = {
  dark: ['#000000', '#e8e8e8', '#7d7d7d', '#4da3ff', '#3fb950', '#ff6b6b'],
  light: ['#ffffff', '#1a1a1a', '#707070', '#0b62c4', '#1a7f37', '#cf222e'],
};
const ROLES = ['bg', 'fg', 'muted', 'accent', 'added', 'removed'];
// Unusual colours: whatever does not follow the palette shows up at once.
const CUSTOM = {
  dark: ['#102030', '#fff0a0', '#a07050', '#ff00ff', '#00ffcc', '#ff8800'],
  light: ['#f0ffe0', '#301050', '#907060', '#008080', '#5050ff', '#aa0055'],
};
const storage = (theme) => ({
  theme,
  colors: Object.fromEntries(THEMES.flatMap((name) => ROLES.map((role, i) => [`--${name}-${role}`, CUSTOM[name][i]]))),
});

// With the letters taken away, no blended pixel is allowed: returns the colours of a screenshot.
async function coloursWithoutText(page) {
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`*, *::selection { color: transparent !important; -webkit-text-fill-color: transparent !important;
      text-decoration: none !important; }`);
    document.adoptedStyleSheets = [sheet];
  });
  const image = (await page.screenshot({ caret: 'initial' })).toString('base64');
  await page.evaluate(() => { document.adoptedStyleSheets = []; });
  const canvas = await page.context().newPage();
  const colours = await canvas.evaluate(async (data) => {
    const picture = new Image();
    picture.src = `data:image/png;base64,${data}`;
    await picture.decode();
    const context = Object.assign(document.createElement('canvas'), { width: picture.width, height: picture.height }).getContext('2d');
    context.drawImage(picture, 0, 0);
    const pixels = new Uint32Array(context.getImageData(0, 0, picture.width, picture.height).data.buffer);
    return [...new Set(pixels)].map((pixel) =>
      `#${[pixel, pixel >> 8, pixel >> 16].map((part) => (part & 255).toString(16).padStart(2, '0')).join('')}`);
  }, image);
  await canvas.close();
  return colours;
}

together('palette', () => {
  for (const theme of THEMES) {
    for (const [kind, palette] of Object.entries({ default: DEFAULTS, custom: CUSTOM })) {
      test(`only the palette is on the screen: ${theme}, ${kind} colours`, async (t) => {
        const { page } = await shared.open(t, {
          theme, width: kind === 'default' ? WIDTHS[0] : WIDTHS[1], storage: kind === 'custom' ? storage(theme) : undefined,
        });
        const [bg, , muted, accent, added, removed] = palette[theme];
        const check = async (state, expected, allowed) => {
          const colours = await coloursWithoutText(page);
          assert.deepEqual(colours.filter((colour) => !allowed.includes(colour)), [], state);
          for (const colour of expected) assert.ok(colours.includes(colour), `${state}: ${colour} is missing`);
        };

        await waitForFiles(page, /./);
        await versions(page).nth(1).hover();
        await check('one version', [bg, muted, accent], palette[theme]);

        await versions(page).nth(250).locator('.check').click();
        await waitForFiles(page, '→');
        await page.keyboard.press('ArrowDown'); // focus on a row
        await check('comparison', [bg, muted, accent, added, removed], palette[theme]);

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

    test(`the password form keeps to the palette: ${theme}`, async (t) => {
      const { page } = await shared.open(t, { theme, logIn: false });
      await page.locator('input[type=password]').waitFor();
      const colours = await coloursWithoutText(page);
      assert.deepEqual(colours.filter((colour) => !DEFAULTS[theme].includes(colour)), []);
      const caret = await page.locator('input[type=password]').evaluate((input) => getComputedStyle(input).caretColor);
      assert.equal(caret, theme === 'dark' ? 'rgb(77, 163, 255)' : 'rgb(11, 98, 196)');
    });
  }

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
    assert.equal(await page.locator('.colors .swatch').count(), 12);

    await field('akcent, motyw ciemny').fill('#ff00ff');
    assert.equal(await root('--accent'), '#ff00ff');
    assert.equal(await page.locator('.bar .accent').first().evaluate((bar) => getComputedStyle(bar).backgroundColor), 'rgb(255, 0, 255)');
    await field('akcent, motyw jasny').fill('#00ff00');
    assert.equal(await root('--accent'), '#ff00ff', 'the other theme changes on its own');

    await field('akcent, motyw ciemny').fill('#ff00f');
    assert.equal(await field('akcent, motyw ciemny').getAttribute('aria-invalid'), 'true');
    assert.equal(await root('--accent'), '#ff00ff', 'a wrong value changes nothing');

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
    assert.equal(await field('akcent, motyw ciemny').inputValue(), '#4da3ff');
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
