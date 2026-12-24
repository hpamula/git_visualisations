// Shared by the browser tests: one mock server and one browser per test file.
import assert from 'node:assert/strict';
import { after, before, describe } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { chromium } from 'playwright';
import { comparePaths, startMock } from '../support/mock-server.mjs';

export const THEMES = ['dark', 'light'];
export const WIDTHS = [1440, 900];

const PATIENCE = 15_000; // ms, for whatever should appear: many browsers at once make each of them slow

// Every test has its own server and page, so a few of them may run at once: more of those that mostly wait.
export const together = (name, tests, concurrency = 4) => describe(name, { concurrency }, tests);

export function setUp() {
  const shared = {};
  before(async () => {
    shared.browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  });
  after(() => shared.browser.close());

  // Opens the interface with its own mock server and closes both at the end of the test.
  shared.open = async (t, { theme = 'dark', width = 1440, address = '', logIn = true, touch = false, storage, view, prepare } = {}) => {
    const mock = await startMock();
    prepare?.(mock);
    const context = await shared.browser.newContext({ colorScheme: theme, hasTouch: touch, viewport: { width, height: 900 } });
    t.after(async () => {
      await context.close();
      await mock.close();
    });
    context.setDefaultTimeout(PATIENCE);
    if (storage) await context.addInitScript((value) => localStorage.setItem('git-visualisations', value), JSON.stringify(storage));
    if (view) await context.addInitScript((value) => localStorage.setItem('git-visualisations.view', value), view);
    const page = await context.newPage();
    const problems = [];
    page.on('pageerror', (error) => problems.push(String(error)));
    page.on('dialog', (dialog) => { problems.push(`dialog: ${dialog.message()}`); dialog.dismiss(); });
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) problems.push(message.text());
    });
    if (logIn) await context.request.post(`${mock.url}/api/login`, { data: { password: mock.password }, headers: { origin: mock.url } });
    await page.goto(`${mock.url}/${address}`);
    return { mock, page, problems };
  };
  return shared;
}

// The default palette, in the order in which the page lists it. What can be clicked is in `accent`, or in `current` when a
// click would change nothing.
export const COLOURS = {
  dark: {
    bg: '#000000', fg: '#e8e8e8', muted: '#7d7d7d', accent: '#4da3ff', current: '#f07ac8',
    ext1: '#3fd9c0', ext2: '#dccb14', ext3: '#d54e03', ext4: '#b73ed7', ext5: '#d3bbff', added: '#3fb950', removed: '#ff6b6b',
  },
  light: {
    bg: '#ffffff', fg: '#1a1a1a', muted: '#707070', accent: '#0b62c4', current: '#9a1669',
    ext1: '#045e62', ext2: '#819500', ext3: '#832d00', ext4: '#741e83', ext5: '#957dda', added: '#1a7f37', removed: '#cf222e',
  },
};
export const rgb = (hex) => `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`; // as styles say it
export const pixel = (hex) => parseInt(hex.slice(1), 16); // as readPixels() does

// The role of the palette that a text is written in, at any theme.
export const roleOf = (locator) => locator.evaluate((element, roles) => {
  const probe = document.createElement('i');
  document.body.append(probe);
  const { color } = getComputedStyle(element);
  const found = roles.find((role) => {
    probe.style.color = `var(--${role})`;
    return getComputedStyle(probe).color === color;
  });
  probe.remove();
  return found;
}, ['accent', 'current', 'fg', 'muted']);

// What a file's bar should be coloured with, for the ranking of the mock server.
export function colorOf(path, ranking = ['txt', 'mjs', 'css', 'html', 'json']) {
  const extension = /[^/]\.([^./]+)$/.exec(path)?.[1].toLowerCase();
  return ['ext1', 'ext2', 'ext3', 'ext4', 'ext5'][ranking.indexOf(extension)] ?? 'muted';
}

// What is different in the files of two versions, worked out from their lists: [{ path, status, fromSize, toSize,
// twin }]. A size is null when the file is not there or its size is unknown.
export function comparison(repo, from, to) {
  const [before, after] = [from, to].map((sha) => new Map(repo.files(sha).files.map((file) => [file.path, file])));
  const sameContents = (files, { id, size }) => (size === 0 ? null : [...files.values()].find((file) => file.id === id)?.path ?? null);
  return [...new Set([...before.keys(), ...after.keys()])].sort(comparePaths).map((path) => {
    const [a, b] = [before.get(path), after.get(path)];
    return {
      path,
      status: !a ? 'added' : !b ? 'removed' : a.id === b.id ? 'same' : 'changed',
      fromSize: a?.size ?? null,
      toSize: b?.size ?? null,
      twin: a && b ? null : a ? sameContents(after, a) : sameContents(before, b),
    };
  });
}

// The bars of a file from the top: [{ role, size, at, span }]. `at` and `span` count the slots of its row, each
// as high as the row of a file in one version. A file of unknown size has none.
const known = (bars) => bars.filter(({ size }) => size !== null);
export const inOneVersion = ({ path, size }) => known([{ role: colorOf(path), size, at: 0, span: 1 }]);

export const inComparison = ({ status, fromSize, toSize }) => known(status === 'same'
  ? [{ role: 'muted', size: toSize, at: 0, span: 2 }]
  : [{ role: 'removed', size: fromSize, at: 0, span: 1 }, { role: 'added', size: toSize, at: 1, span: 1 }]);

export const SCALES = {
  'log₂': (size, max) => Math.log2(size + 1) / Math.log2(max + 1),
  liniowa: (size, max) => size / max,
};

// Room before all bars, in px, for the two squares of a row.
export const GUTTER = { files: 24, versions: 36 };

// The edge of the header, where nothing reacts to the pointer; the panel is full of versions.
export const pointAtNothing = (page) => page.mouse.move(800, 4);

export const pickOption = (page, name) => page.locator('.options').getByText(name, { exact: true }).click();

// The switch of descriptions: the view with them is called `names`, the one without them `bars`.
const VIEWS = { names: 'tak', bars: 'nie' };
export const pickView = (page, view) => page.locator('[aria-label=opisy]').getByText(VIEWS[view], { exact: true }).click();

export const headerHeight = (page) => page.locator('header').evaluate((header) => header.clientHeight);

export const title = (page) => page.locator('header .title');
export const versions = (page) => page.locator('.version');

export async function waitForFiles(page, subject) {
  await title(page).filter({ hasText: subject }).waitFor();
  await page.waitForFunction(() => document.querySelector('.status').textContent === '');
}

export const selectedShas = (page) => page.locator('.version[aria-selected=true]')
  .evaluateAll((rows) => rows.map((row) => row.dataset.sha));

// What an observer of sizes does is there with the next frame, and so is all that is painted.
export const nextFrame = (page) => page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));

// Paints the whole page again. When only a part of it is, a smoothed letter can leave a trace just outside its own box.
export const repaint = async (page) => {
  await page.evaluate(() => document.documentElement.style.setProperty('background-color', 'red'));
  await nextFrame(page);
  await page.evaluate(() => document.documentElement.style.removeProperty('background-color'));
  await nextFrame(page);
};

// For what comes after a while: asks until the answer is as expected.
export async function eventually(ask, expected, message) {
  const end = Date.now() + PATIENCE;
  for (;;) {
    const answer = await ask();
    if (Date.now() > end || isDeepStrictEqual(answer, expected)) return assert.deepEqual(answer, expected, message);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
}

// Holds the answers for these addresses back until the returned function is called.
export async function hold(page, pattern, options) {
  const gate = Promise.withResolvers();
  await page.route(pattern, async (route) => {
    await gate.promise;
    await route.continue().catch(() => {}); // the page may not want it any more
  }, options);
  return async () => {
    gate.resolve();
    await page.unroute(pattern);
  };
}

// The small repository, with a refresh that fails: nothing will be drawn again by itself.
export async function openGarden(shared, t, options) {
  const opened = await shared.open(t, { address: '#repo=garden', prepare: (server) => { server.failRefresh = true; }, ...options });
  await waitForFiles(opened.page, 'Hostile');
  await opened.page.getByText('nie udało się odświeżyć').waitFor();
  await waitForFiles(opened.page, 'Hostile');
  const repo = opened.mock.repos.get('garden');
  const { files } = repo.files(repo.head);
  return { ...opened, files, indexOf: (path) => files.findIndex((file) => file.path === path) };
}

// The same, comparing its oldest version with the newest one, with all files.
export async function openGardenComparison(shared, t, options) {
  const opened = await openGarden(shared, t, options);
  const { page, mock } = opened;
  await versions(page).nth(3).locator('.check').click();
  await waitForFiles(page, '→');
  await pickOption(page, 'wszystkie');
  const repo = mock.repos.get('garden');
  const files = comparison(repo, repo.commits[0].sha, repo.head);
  return { ...opened, files, indexOf: (path) => files.findIndex((file) => file.path === path) };
}

// It is compared with another small repository, which has some files of the same names. The list has versions of the first one.
export async function openGroups(shared, t, options) {
  const opened = await shared.open(t, {
    address: '#repo=garden&g1=garden&g2=meadow',
    prepare: (server) => {
      server.failRefresh = true;
      const meadow = server.repos.get('meadow');
      meadow.commit('Mow', { 'README.md': 900, 'grows.txt': 50, 'scythe.css': 10 });
      meadow.commit('Rake', { 'grows.txt': 60, 'rake.css': 20 });
    },
    ...options,
  });
  await waitForFiles(opened.page, 'porównanie grup repo');
  return opened;
}

// The lines of the field with picked files; null when there is no field, because nothing is picked or shown.
export const pickedLines = (page) => page.locator('.selection textarea').evaluate((field) => (
  field.checkVisibility() ? field.value.split('\n') : null));

// Where a row is on the screen: its left edge, its middle and its right edge.
export const rowPlace = (page, index) => page.locator('.files').evaluate((list, i) => {
  const { left, top } = list.getBoundingClientRect();
  const step = parseFloat(list.style.getPropertyValue('--step')); // from one row to the next
  return { x: left, y: top - list.scrollTop + (i + 0.5) * step, right: left + list.clientWidth - 2 };
}, index);

export const subjectOf = (mock, id, sha) => mock.repos.get(id).find(sha).subject;

const canvasPages = new WeakMap(); // context -> its page for pictures: opening one takes longer than all the rest

// The pixels of a screenshot as numbers, 0xrrggbb, from the upper left corner.
export async function readPixels(page, clip) {
  const data = (await page.screenshot({ caret: 'initial', clip })).toString('base64');
  if (!canvasPages.has(page.context())) canvasPages.set(page.context(), await page.context().newPage());
  const { width, bytes } = await canvasPages.get(page.context()).evaluate(async (source) => {
    const picture = new Image();
    picture.src = `data:image/png;base64,${source}`;
    await picture.decode();
    const size = { width: picture.width, height: picture.height };
    const context = Object.assign(document.createElement('canvas'), size).getContext('2d');
    context.drawImage(picture, 0, 0);
    const image = context.getImageData(0, 0, size.width, size.height).data;
    let text = '';
    for (let i = 0; i < image.length; i += 8192) text += String.fromCharCode(...image.subarray(i, i + 8192));
    return { width: size.width, bytes: btoa(text) };
  }, data);
  const image = Buffer.from(bytes, 'base64');
  return { width, pixels: Uint32Array.from({ length: image.length / 4 }, (_, i) => image.readUInt32BE(i * 4) >>> 8) };
}

// ---- The two squares before every row of both lists

// The first square when it is lit, and the dot in its place when it is not: [left, top, width, height], worked out by
// hand for rows whose bars take so many px.
const SQUARES = {
  1: { lit: [0, 0, 4, 1], dot: [0, 0, 3, 1] },
  3: { lit: [0, 0, 4, 3], dot: [0, 0, 3, 3] },
  5: { lit: [0, 0, 5, 5], dot: [1, 1, 3, 3] },
  7: { lit: [0, 0, 7, 7], dot: [2, 2, 3, 3] },
  11: { lit: [0, 2, 7, 7], dot: [2, 4, 3, 3] },
  23: { lit: [0, 8, 7, 7], dot: [2, 10, 3, 3] },
  29: { lit: [0, 11, 7, 7], dot: [2, 13, 3, 3] },
  59: { lit: [0, 26, 7, 7], dot: [2, 28, 3, 3] },
  119: { lit: [0, 56, 7, 7], dot: [2, 58, 3, 3] },
  'a file with a name': { lit: [0, 6, 7, 7], dot: [2, 8, 3, 3] },
  'a version with a name': { lit: [0, 9, 7, 7], dot: [2, 11, 3, 3] },
};
const SECOND = 11; // px from the first square to the second one

// Everything painted before some rows, up to where bars begin; `wanted` has indexes of rows, { files, versions }, and so
// does the answer, for each row [[colour, left, top, width, height]] in px from its corner. What is not a rectangle of
// one colour in whole pixels falls into more than one. The last px is left out, for a smoothed letter may reach into it.
export async function paintedBefore(page, wanted) {
  const { boxes, theme } = await page.evaluate(([indexes, room]) => ({
    boxes: Object.entries(indexes).flatMap(([kind, rows]) => {
      const all = document.querySelectorAll(kind === 'files' ? '.file' : '.version');
      return rows.map((row) => {
        const { x, y, height } = all[row].getBoundingClientRect();
        return { kind, x, y, height, width: room[kind] - 1 };
      });
    }),
    theme: document.documentElement.dataset.theme,
  }), [wanted, GUTTER]);
  const [x, y] = ['x', 'y'].map((name) => Math.min(...boxes.map((box) => box[name])));
  const [right, bottom] = [Math.max(...boxes.map((box) => box.x + box.width)), Math.max(...boxes.map((box) => box.y + box.height))];
  const { width, pixels } = await readPixels(page, { x, y, width: right - x, height: bottom - y });
  const found = Object.fromEntries(Object.keys(wanted).map((kind) => [kind, []]));
  for (const box of boxes) {
    const own = Array.from({ length: box.height }, (_, line) => (
      [...pixels.subarray((box.y - y + line) * width + box.x - x, (box.y - y + line) * width + box.x - x + box.width)])).flat();
    found[box.kind].push(rectanglesIn(own, box.width, pixel(COLOURS[theme].bg)));
  }
  return { ...found, theme };
}

function rectanglesIn(pixels, width, bg) {
  const found = [];
  for (let start = 0; start < pixels.length; start += 1) {
    const colour = pixels[start];
    if (colour === bg) continue;
    const [left, top] = [start % width, Math.floor(start / width)];
    const isPart = (x, y) => x < width && pixels[y * width + x] === colour;
    let [right, bottom] = [left, top];
    while (isPart(right + 1, top)) right += 1;
    while (Array.from({ length: right - left + 1 }, (_, i) => isPart(left + i, bottom + 1)).every(Boolean)) bottom += 1;
    for (let line = top; line <= bottom; line += 1) pixels.fill(bg, line * width + left, line * width + right + 1);
    found.push([colour, left, top, right - left + 1, bottom - top + 1]);
  }
  return found;
}

// Checks the squares on the screen, { files, versions }: of `rows`, the first square of those in `picked` is lit, the
// others have a dot; the second one is there only for those in `lit`, see litRows(). `height` is what the bars of a row
// take, or a name from the table. `frame` is the height of these rows when their list has the frame of the focus: its left side
// lies before the squares of versions, while files have it out of their rows.
export async function checkSquares(page, lists, message = '') {
  const painted = await paintedBefore(page, Object.fromEntries(Object.entries(lists).map(([kind, { rows }]) => [kind, rows])));
  const [white, grey, blue] = ['fg', 'muted', 'accent'].map((role) => pixel(COLOURS[painted.theme][role]));
  for (const [kind, { rows, height, picked = [], lit = [], frame = 0 }] of Object.entries(lists)) {
    const edge = kind === 'files' ? 0 : 12;
    const at = ([left, ...others], more = 0) => [edge + more + left, ...others];
    rows.forEach((index, i) => {
      const expected = [
        picked.includes(index) ? [white, ...at(SQUARES[height].lit)] : [grey, ...at(SQUARES[height].dot)],
        ...(lit.includes(index) ? [[white, ...at(SQUARES[height].lit, SECOND)]] : []),
        ...(frame && kind === 'versions' ? [[blue, 0, 0, 2, frame]] : []),
      ].sort((a, b) => a[2] - b[2] || a[1] - b[1]);
      assert.deepEqual(painted[kind][i], expected, `${message}: ${kind}, row ${index}, ${height}`);
    });
  }
}

// ---- What belongs together in the two lists

// Indexes of the rows of `files` or `versions` whose second square is lit: of the one that is pointed at, or of all that have
// to do with what is pointed at in the other list.
export const litRows = (page, kind) => page.locator(`.${kind}`).evaluate((list) => (
  [...list.querySelectorAll('.file, .version')].flatMap((row, index) => (
    getComputedStyle(row.querySelector('.check') ?? row, '::after').display === 'none' ? [] : [index]))));

// Indexes of the versions that changed a picked file. Their bars are white, and no others are; one of unknown size has none.
export const touchedVersions = (page) => page.locator('.versions').evaluate((list) => {
  const white = getComputedStyle(document.documentElement).color;
  return [...list.querySelectorAll('.version')].flatMap((row, index) => {
    const isTouched = row.classList.contains('touched');
    const bar = row.querySelector('.part');
    if (bar && (getComputedStyle(bar).backgroundColor === white) !== isTouched) return [`${index}: ${isTouched ? 'is not' : 'should not be'} white`];
    return isTouched ? [index] : [];
  });
});

// Checks the marks over the scrollbar of `files` or `versions`: the left half has one for every row in `picked`, the right half
// for every row in `pointed`, each 4 px wide and 2 px high. A list that has room for all its rows needs none.
export async function checkMarks(page, kind, { picked = [], pointed = [] }, message = '') {
  const { marks, count, height, isLonger } = await page.locator(`.${kind}`).evaluate((list) => {
    const { left, right, top, height: whole } = list.getBoundingClientRect();
    return {
      marks: [...list.nextElementSibling.children].map((mark) => {
        const box = mark.getBoundingClientRect();
        return [box.left === right - 10 ? 'picked' : box.right === right && box.left > left ? 'pointed' : 'out of place', box.top - top, box.width, box.height];
      }),
      count: list.querySelectorAll('.file, .version').length,
      height: whole,
      isLonger: list.scrollHeight > list.clientHeight,
    };
  });
  const tops = (rows) => (isLonger ? rows.map((index) => Math.round((index / count) * (height - 2))) : []);
  const expected = Object.entries({ picked, pointed }).flatMap(([half, rows]) => (
    [...new Set(tops(rows).flatMap((top) => [top, top + 1]))].sort((a, b) => a - b).map((line) => [half, line, 4])));
  // Line after line of px, as marks that touch each other are one element.
  const painted = marks.flatMap(([half, top, width, long]) => Array.from({ length: long }, (_, line) => [half, top + line, width]));
  assert.deepEqual(painted, expected, `${message}: marks of ${kind}`);
}
