import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRandom, FakeRepo } from '../support/mock-server.mjs';
import {
  checkSquares, COLOURS, GUTTER, nextFrame, openGarden, openGardenComparison, pickOption, pickView, pointAtNothing, readPixels, rgb, rowPlace, setUp, together,
  THEMES, versions, waitForFiles, WIDTHS,
} from './browser.mjs';

const shared = setUp();

const ROLES = Object.keys(COLOURS.dark);
const DEFAULTS = Object.fromEntries(THEMES.map((theme) => [theme, Object.values(COLOURS[theme])]));
// Unusual colours: whatever does not follow the palette shows up at once.
const CUSTOM = {
  dark: ['#102030', '#fff0a0', '#a07050', '#ff00ff', '#7788ff', '#00aa11', '#123456', '#654321', '#ab00cd', '#00dcba', '#00ffcc', '#ff8800'],
  light: ['#f0ffe0', '#301050', '#907060', '#008080', '#ee3300', '#33cc99', '#456789', '#987654', '#bada55', '#c0ffee', '#5050ff', '#aa0055'],
};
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
        const [bg, fg, muted, accent, current, ext1, ext2, ext3, ext4, ext5, added, removed] = palette[theme];
        const extensions = [ext1, ext2, ext3, ext4, ext5, muted];
        const check = async (state, expected, allowed) => {
          const colours = await coloursWithoutText(page);
          assert.deepEqual(colours.filter((colour) => !allowed.includes(colour)), [], state);
          for (const colour of expected) assert.ok(colours.includes(colour), `${state}: ${colour} is missing`);
        };

        await waitForFiles(page, /./);
        await versions(page).nth(1).hover();
        await check('a version pointed at', [bg, fg, accent, current, ...extensions], palette[theme]);
        await page.locator('.file').nth(20).hover();
        await check('a file pointed at', [bg, fg, accent, current, ...extensions], palette[theme]);
        await pickView(page, 'names');
        await check('names', [bg, accent, current, ...extensions], palette[theme]);

        await versions(page).nth(250).locator('.check').click();
        await waitForFiles(page, '→');
        await page.keyboard.press('ArrowDown'); // focus on a row
        await check('comparison, names', [bg, fg, muted, accent, added, removed], palette[theme]);
        await pickView(page, 'bars');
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
        await check('selected text', [fg, accent], both);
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
        const parts = () => page.locator('.file').evaluateAll((rows) => rows.map((row) => (
          [...row.querySelectorAll('.part')].flatMap((part) => ['', '::after'].map((box) => getComputedStyle(part, box).backgroundColor)))));
        const before = await parts();
        // Eleven files, one with a very long name: the field scrolls both ways.
        await page.locator('.file').evaluateAll((rows) => rows.slice(0, 11).forEach((row) => row.click()));
        const field = page.locator('.selection textarea');
        assert.ok(await field.evaluate((area) => area.scrollWidth > area.clientWidth && area.scrollHeight > area.clientHeight));
        await check('bars', [bg, fg, muted, accent]);
        assert.deepEqual(await parts(), before, 'picked files keep the colours of their bars');
        assert.equal(before.flat().length, 2 * files.filter(({ size }) => size !== null).length);

        const style = await field.evaluate((area) => {
          const { color, backgroundColor, fontFamily } = getComputedStyle(area);
          const { color: caption, borderTopColor } = getComputedStyle(area.parentElement.firstChild);
          return { color, backgroundColor, isMono: /monospace/.test(fontFamily), caption, borderTopColor, line: getComputedStyle(area.parentElement).borderTopColor };
        });
        assert.deepEqual(style, { color: rgb(accent), backgroundColor: rgb(bg), isMono: true, caption: rgb(muted), borderTopColor: rgb(muted), line: rgb(muted) });

        await field.focus();
        await page.keyboard.press('Control+a');
        await check('marked text', [bg, fg, muted, accent]);
        await page.locator('.selection button').first().focus();
        await page.keyboard.press('Tab');
        await check('a button with the focus', [bg, fg, muted, accent]);
        await pickView(page, 'names');
        await check('names', [bg, fg, muted, accent]);
        assert.deepEqual(await parts(), before, 'and of their frames with the right wall');
      });
    }

    test(`picked rows on the screen: ${theme}`, async (t) => {
      const { page, files, indexOf } = await openGardenComparison(shared, t, { theme });
      const { x, y } = await page.locator('.files').boundingBox();
      const step = 14;
      const bars = async () => {
        await pointAtNothing(page);
        return Buffer.from((await readPixels(page, { x: x + GUTTER.files, y, width: 1000, height: files.length * step })).pixels.buffer);
      };
      const before = await bars();
      const picked = ['grows.txt', 'empty.txt', 'README.md'].map(indexOf); // a difference, no bar, no change
      for (const index of picked) {
        const place = await rowPlace(page, index);
        await page.mouse.click(place.x + 300, place.y);
      }
      assert.ok(before.equals(await bars()), 'bars keep their colours, and there is nothing around them');
      await checkSquares(page, { files: { rows: files.map((_, index) => index), height: 11, picked } });
    });

    test(`the password form keeps to the palette: ${theme}`, async (t) => {
      const { page } = await shared.open(t, { theme, logIn: false });
      await page.locator('input[type=password]').waitFor();
      const colours = await coloursWithoutText(page);
      assert.deepEqual(colours.filter((colour) => !DEFAULTS[theme].includes(colour)), []);
      const caret = await page.locator('input[type=password]').evaluate((input) => getComputedStyle(input).caretColor);
      assert.equal(caret, rgb(COLOURS[theme].accent));
    });
  }

  for (const theme of THEMES) {
    test(`colours of texts: ${theme}`, async (t) => {
      const { page } = await shared.open(t, { theme, view: 'names', address: '#repo=garden' });
      await waitForFiles(page, 'Hostile');
      assert.equal(await page.locator('.unknown').evaluate((text) => getComputedStyle(text).color), rgb(COLOURS[theme].muted));
      await versions(page).nth(3).locator('.check').click();
      await waitForFiles(page, '→');
      await page.getByText('wszystkie', { exact: true }).click();
      await pointAtNothing(page);
      const colours = Object.fromEntries(ROLES.map((role, index) => [role, rgb(DEFAULTS[theme][index])]));
      const expected = {
        '.facts .added': 'added', '.facts .removed': 'removed', '.facts .changed': 'fg', '.legend > span': 'fg',
        '.sign.added': 'added', '.sign.removed': 'removed', '.sign.changed': 'fg',
        '.directory': 'muted', '.fact': 'muted', '.base': 'accent', '.details': 'muted', '.slash': 'muted',
        '.version[aria-selected=true] .subject': 'accent', '.version[aria-selected=false] .subject': 'accent',
        '.repos [aria-pressed=true]': 'current', '.repos [aria-pressed=false]': 'accent',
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
    await page.getByLabel('klikalne, motyw ciemny').and(page.locator('input')).fill('#ff00ff');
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
    assert.equal(await page.locator('.colors .swatch').count(), 24);

    await field('klikalne, motyw ciemny').fill('#ff00ff');
    assert.equal(await root('--accent'), '#ff00ff');
    assert.equal(await versions(page).nth(1).locator('.part').evaluate((bar) => getComputedStyle(bar).backgroundColor), 'rgb(255, 0, 255)');
    await field('klikalne, motyw jasny').fill('#00ff00');
    assert.equal(await root('--accent'), '#ff00ff', 'the other theme changes on its own');

    await field('klikalne, motyw ciemny').fill('#ff00f');
    assert.equal(await field('klikalne, motyw ciemny').getAttribute('aria-invalid'), 'true');
    assert.equal(await root('--accent'), '#ff00ff', 'a wrong value changes nothing');
    const border = () => field('klikalne, motyw ciemny').evaluate((input) => getComputedStyle(input).borderTopColor);
    assert.equal(await border(), 'rgb(255, 107, 107)', 'a wrong value is marked');
    await field('klikalne, motyw ciemny').fill('#ff00ff');
    assert.equal(await border(), 'rgb(125, 125, 125)');

    await swatch('grupa 2, nowsze, motyw ciemny').click();
    assert.equal(await page.locator('input[type=range]').count(), 3);
    await page.getByLabel('odcień: grupa 2, nowsze, motyw ciemny').fill('0');
    const reddish = await field('grupa 2, nowsze, motyw ciemny').inputValue();
    assert.match(reddish, /^#[0-9a-f]{6}$/);
    assert.equal(await root('--added'), reddish);
    await page.getByLabel('jasność: grupa 2, nowsze, motyw ciemny').fill('0');
    assert.equal(await root('--added'), '#000000');
    await page.getByLabel('jasność: grupa 2, nowsze, motyw ciemny').fill('60');
    assert.notEqual(await root('--added'), '#999999', 'hue and saturation survive black');
    await field('grupa 2, nowsze, motyw ciemny').fill('#0000ff');
    assert.equal(await page.getByLabel('odcień: grupa 2, nowsze, motyw ciemny').inputValue(), '240');
    await swatch('grupa 2, nowsze, motyw ciemny').click();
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
    assert.equal(await field('klikalne, motyw ciemny').inputValue(), '#4da3ff');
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
      'klikalne', 'klikalne, bez skutku', '.txt', '.<b>', '.css', `.${long}`, 'rozszerzenie 5', 'grupa 2, nowsze', 'grupa 1, starsze']);
    const columns = await page.locator('.color:not(.heading)').evaluateAll((rows) => rows.map((row) => row.lastChild.getBoundingClientRect().right));
    assert.deepEqual(new Set(columns), new Set([columns[0]]), 'a long extension does not push the fields away');
    const values = await page.locator('.color input').evaluateAll((inputs) => inputs.map((input) => input.value));
    const dark = values.filter((_, index) => index % 2 === 0);
    assert.deepEqual(dark, DEFAULTS.dark.with(3, '#ff00ff').with(10, '#00ffff'));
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

// ---- What can be clicked is blue. It is pink when a click would change nothing. Nothing else has these two colours.

// Two small repositories of which everything is known, and one that is too long for the window.
function addRepos(server) {
  server.failRefresh = true;
  server.repos.delete('landscape');
  for (const [id, size] of [['orchard', 4000], ['thicket', 9000]]) {
    const repo = new FakeRepo(id);
    server.repos.set(id, repo);
    repo.commit(`Begin the ${id}`, { 'README.md': 1000, 'app.mjs': size, 'lib/paths.css': 700, [`${id}.txt`]: 300 }, { tags: ['v1'] });
    repo.commit(`Water the ${id}`, { 'app.mjs': size + 500 });
    repo.commit(`Trim the ${id}`, { 'README.md': 1100, 'lib/paths.css': null });
  }
  const forest = new FakeRepo('forest');
  server.repos.set('forest', forest);
  forest.commit('Begin the forest', Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`tree-${index}.txt`, 1000 + index])));
  for (let i = 1; i < 200; i += 1) forest.commit(`Water tree ${i}`, { [`tree-${i}.txt`]: 2000 + i });
}

// Everything that is seen, in the order of the page: { name, colour, isLink }; texts and what fields hold with their colours,
// and elements with those of their backgrounds. Those that can be clicked are kept in the page as `links`, in the same order.
const paintedThings = (page) => page.evaluate(() => {
  const found = [];
  window.links = [];
  const add = (name, element, colour, isLink) => {
    found.push({ name, colour, isLink });
    if (isLink) window.links.push(element);
  };
  const isSeen = (element) => element.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true });
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    if (!isSeen(element)) continue;
    const { color, backgroundColor } = getComputedStyle(element);
    if (element !== node) {
      const range = document.createRange();
      range.selectNodeContents(node);
      if (![...range.getClientRects()].some(({ width, height }) => width && height)) continue;
      const owner = element.closest('button, .version .subject, .file .base');
      add(node.textContent, owner ?? element, color, owner !== null);
    } else if (element.matches("input:not([type='range']), textarea")) {
      add(element.value, element, color, true);
    } else if (element.matches('.version:not(.touched) .part')) { // the others are white, see touchedVersions()
      add(`bar of ${element.closest('.version').querySelector('.subject').textContent}`, element, backgroundColor, true);
    } else if (!element.matches('.swatch')) { // that one is a sample of any colour
      add(element.className, element, backgroundColor, false);
    }
  }
  return found;
});

// `expected` has the names of all that should be pink, null when it does not matter. Tells which of `links` are pink.
async function checkColours(page, expected, message) {
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  const [blue, pink] = ['accent', 'current'].map((role) => rgb(COLOURS[theme][role]));
  const things = await paintedThings(page);
  const isWrong = ({ colour, isLink }) => [blue, pink].includes(colour) !== isLink;
  assert.deepEqual(things.filter(isWrong), [], `${message}: all that can be clicked is blue or pink, and nothing else is`);
  const links = things.filter(({ isLink }) => isLink);
  if (expected) assert.deepEqual(links.filter(({ colour }) => colour === pink).map(({ name }) => name), expected, `${message}: what is pink`);
  return links.map(({ colour }) => colour === pink);
}

const settle = async (page, isRefreshing = false) => {
  await page.waitForFunction((isHeld) => ['header .status', ...(isHeld ? [] : ['.refresh span'])]
    .every((name) => !document.querySelector(name)?.textContent.endsWith('…')), isRefreshing);
  await nextFrame(page);
};

// The address and the whole page: its elements, what fields hold and how far everything is scrolled.
const look = (page) => page.evaluate(() => [
  location.href, history.length, document.title, ...document.documentElement.outerHTML.split(/(?=<)/),
  ...[...document.querySelectorAll('input, textarea')].map(({ value }) => value),
  ...[...document.querySelectorAll('body *')].flatMap(({ scrollTop, scrollLeft }, index) => (scrollTop || scrollLeft ? [[index, scrollTop, scrollLeft]] : [])),
]);

async function pointAtLink(page, index) {
  const [x, y, isThere] = await page.evaluate((i) => {
    const link = window.links[i];
    link.scrollIntoView({ block: 'nearest' });
    const { left, top, width, height } = link.getClientRects()[0];
    const place = [left + Math.min(width / 2, 30), top + height / 2];
    return [...place, link.contains(document.elementFromPoint(...place))];
  }, index);
  assert.ok(isThere, `link ${index} can be reached`);
  await page.mouse.move(x, y);
}

together('the colours of what can be clicked', () => {
  const pick = async (page, ...indexes) => {
    for (const index of indexes) {
      const { x, y } = await rowPlace(page, index);
      await page.mouse.click(x + 300, y);
    }
  };
  const settings = (page, name) => page.locator('.settings').getByText(name, { exact: true });
  const never = (page, address) => page.route(address, () => {}); // no answer until the page is closed
  const field = (page) => page.getByLabel('tło, motyw jasny', { exact: true }).and(page.locator('input'));
  const [orchard, groups] = ['#repo=orchard', '#repo=orchard&g1=thicket&g2=orchard'];
  const usual = ['ciemny', 'nie', 'foldery', 'log₂'];
  const named = ['ciemny', 'tak', 'foldery', 'log₂'];
  const newest = ['Trim the orchard', 'bar of Trim the orchard'];

  // Files go like this: app.mjs, orchard.txt, README.md; the newest version changed only the last one.
  const states = {
    'one version': { pink: ['orchard', newest[1], ...usual] },
    'one version, light': { options: { theme: 'light' }, pink: ['orchard', newest[1], 'jasny', ...usual.slice(1)] },
    'one version with descriptions': { options: { view: 'names' }, pink: ['orchard', ...newest, ...named] },
    'one version with descriptions, by changes, light': {
      options: { view: 'names', theme: 'light' },
      go: (page) => pickOption(page, 'często zmieniane'),
      pink: ['orchard', ...newest, 'jasny', 'tak', 'często zmieniane', 'log₂'],
    },
    'two versions': { go: (page) => versions(page).nth(2).locator('.check').click(), pink: ['orchard', 'ciemny', 'różnice', ...usual.slice(1)] },
    'two versions with descriptions, by changes': {
      options: { view: 'names' },
      go: async (page) => {
        await versions(page).nth(2).locator('.check').click();
        for (const option of ['wszystkie', 'często zmieniane', 'liniowa']) await pickOption(page, option);
      },
      pink: ['orchard', 'ciemny', 'wszystkie', 'tak', 'często zmieniane', 'liniowa'],
    },
    'one group': { address: `${orchard}&g1=thicket`, pink: ['orchard', newest[1], ...usual] },
    'two groups': { address: groups, pink: ['orchard', newest[1], 'ciemny', 'wszystkie', ...usual.slice(1)] },
    'two groups with descriptions, light': {
      address: groups, options: { view: 'names', theme: 'light' }, pink: ['orchard', ...newest, 'jasny', 'wszystkie', ...named.slice(1)],
    },
    'picked files': { go: (page) => pick(page, 0, 1), pink: ['orchard', newest[1], ...usual] },
    'picked files, one of them from the shown version': { go: (page) => pick(page, 0, 2), pink: ['orchard', ...usual] },
    'picked files with descriptions': { options: { view: 'names' }, go: (page) => pick(page, 1, 2), pink: ['orchard', newest[0], ...named] },
    'scrolled lists, and files that were just copied': {
      todo: 'the option that is already chosen draws the list again: it goes to its top, and the remark about copying goes away',
      address: '#repo=forest',
      go: async (page) => {
        await pick(page, 1, 2);
        await page.locator('.selection').getByText('kopiuj').click();
        await page.evaluate(() => ['.files', '.versions'].forEach((name) => { document.querySelector(name).scrollTop = 100; }));
      },
      pink: ['forest', 'bar of Water tree 199', ...usual],
    },
    colours: {
      go: async (page) => {
        await settings(page, 'kolory').click();
        await page.locator('.swatch').first().click();
      },
      pink: ['orchard', newest[1], 'przywróć domyślne', ...usual],
    },
    'colours, one of them changed': {
      go: async (page) => {
        await settings(page, 'kolory').click();
        await field(page).fill('#fffffe');
      },
      pink: ['orchard', newest[1], ...usual],
    },
    'colours, a wrong value': {
      go: async (page) => {
        await settings(page, 'kolory').click();
        await field(page).fill('#zz');
      },
      pink: ['orchard', newest[1], ...usual],
    },
    shortcuts: { go: (page) => settings(page, 'skróty').click(), pink: ['orchard', newest[1], ...usual] },
    'a refresh on its way': {
      isRefreshing: true, prepare: (page) => never(page, '**/refresh'), pink: ['orchard', 'odśwież', newest[1], ...usual],
    },
    'a refresh on its way, of one group': { // the other one can be refreshed again
      address: groups,
      isRefreshing: true,
      prepare: (page) => never(page, '**/thicket/refresh'),
      pink: ['orchard', newest[1], 'ciemny', 'wszystkie', ...usual.slice(1)],
    },
    'a refresh on its way, of both groups': {
      address: groups,
      isRefreshing: true,
      prepare: (page) => never(page, '**/refresh'),
      pink: ['orchard', 'odśwież', newest[1], 'ciemny', 'wszystkie', ...usual.slice(1)],
    },
    'a repository without versions': { address: '#repo=meadow', pink: ['meadow', 'ciemny'] },
    'the password': { options: { logIn: false }, pink: ['ciemny'] },
    'the password on its way': {
      options: { logIn: false },
      go: async (page) => {
        await never(page, '**/login');
        await page.locator('main input').fill('something');
        await page.locator('main input').press('Enter');
      },
      pink: ['ciemny', 'wejdź'],
    },
  };
  for (const [name, { address = orchard, options, prepare, go, isRefreshing, pink, todo }] of Object.entries(states)) test(name, { todo }, async (t) => {
    // With a refresh that never ends the page has to be told so before it is opened.
    const { page, problems } = await shared.open(t, { address: prepare ? '#repo=meadow' : address, prepare: addRepos, ...options });
    if (prepare) {
      await settle(page);
      await prepare(page);
      await page.goto(`${page.url().split('#')[0]}${address}`);
      await page.reload();
    }
    if (options?.logIn === false) await page.locator('main input').waitFor();
    else if (address !== '#repo=meadow') {
      await page.locator('.file').first().waitFor();
      await page.locator('.version .part').first().waitFor({ state: 'attached' });
    }
    await settle(page, isRefreshing);
    await go?.(page);
    await settle(page, isRefreshing);
    await pointAtNothing(page);
    const arePink = await checkColours(page, pink, name);

    // Whatever is pink can be clicked without any effect.
    for (const [index, isPink] of arePink.entries()) {
      if (!isPink) continue;
      await pointAtLink(page, index);
      await settle(page, isRefreshing);
      const before = await look(page);
      await page.mouse.down();
      await page.mouse.up();
      await settle(page, isRefreshing);
      assert.deepEqual(await look(page), before, `${name}, link ${index}`);
    }
    await pointAtNothing(page);
    await checkColours(page, pink, `${name}, after all clicks`);
    assert.deepEqual(problems, []);
  });

  for (const seed of [1, 2]) test(`whatever is clicked, one after another: blue does something, pink does not: ${seed}`, async (t) => {
    const { mock, page, problems } = await shared.open(t, { address: orchard, prepare: addRepos });
    await page.locator('.file').first().waitFor();
    await settle(page);
    await pick(page, 1);
    const random = createRandom(seed);
    const clicked = [];
    for (let i = 0; i < 40; i += 1) {
      const arePink = await checkColours(page, null, clicked.join(', '));
      const index = Math.floor(random() * arePink.length);
      const [name, isField] = await page.evaluate((at) => {
        const link = window.links[at];
        return [link.closest('.version')?.ariaLabel ?? link.ariaLabel ?? link.textContent, link.matches('input, textarea')];
      }, index);
      if (isField) continue; // it only takes the focus
      clicked.push(name);
      await pointAtLink(page, index);
      await settle(page);
      const [before, asked] = [await look(page), mock.requests.length];
      await page.mouse.down();
      await page.mouse.up();
      await settle(page);
      if (arePink[index]) assert.deepEqual(await look(page), before, clicked.join(', '));
      else if (mock.requests.length === asked) assert.notDeepEqual(await look(page), before, clicked.join(', '));
    }
    assert.deepEqual(problems, []);
  });
});
