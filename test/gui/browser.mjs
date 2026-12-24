// Shared by the browser tests: one mock server and one browser per test file.
import { after, before, describe } from 'node:test';
import { chromium } from 'playwright';
import { startMock } from '../support/mock-server.mjs';

export const THEMES = ['dark', 'light'];
export const WIDTHS = [1440, 900];

// Every test has its own server and page, so a few of them may run at once.
export const together = (name, tests) => describe(name, { concurrency: 4 }, tests);

export function setUp() {
  const shared = {};
  before(async () => {
    shared.browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  });
  after(() => shared.browser.close());

  // Opens the interface with its own mock server and closes both at the end of the test.
  shared.open = async (t, { theme = 'dark', width = 1440, address = '', logIn = true, storage, view, prepare } = {}) => {
    const mock = await startMock();
    prepare?.(mock);
    const context = await shared.browser.newContext({ colorScheme: theme, viewport: { width, height: 900 } });
    t.after(async () => {
      await context.close();
      await mock.close();
    });
    context.setDefaultTimeout(5000);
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

// What a file's bar should be coloured with, for the ranking of the mock server.
export function colorOf(path, ranking = ['txt', 'mjs', 'css', 'html', 'json']) {
  const extension = /[^/]\.([^./]+)$/.exec(path)?.[1].toLowerCase();
  return ['accent', 'ext2', 'ext3', 'ext4', 'ext5'][ranking.indexOf(extension)] ?? 'muted';
}

// The parts of a file's bar in bytes: [{ role, from, to }], or null without a known size.
export const inOneVersion = ({ path, size }) => (size === null ? null : [{ role: colorOf(path), from: 0, to: size }]);

export function inComparison({ path, status, fromSize, toSize }) {
  if (status === 'added') return toSize === null ? null : [{ role: 'added', from: 0, to: toSize }];
  if (status === 'removed') return [{ role: 'removed', from: 0, to: fromSize }];
  if (status === 'same') return [{ role: colorOf(path), from: 0, to: toSize }];
  const [low, high] = [Math.min(fromSize, toSize), Math.max(fromSize, toSize)];
  if (low === high) return [{ role: colorOf(path), from: 0, to: low }];
  return [{ role: colorOf(path), from: 0, to: low }, { role: toSize > fromSize ? 'added' : 'removed', from: low, to: high }];
}

export const SCALES = {
  'log₂': (size, max) => Math.log2(size + 1) / Math.log2(max + 1),
  liniowa: (size, max) => size / max,
};

export const pickOption = (page, name) => page.locator('.options').getByText(name, { exact: true }).click();
export const headerHeight = (page) => page.locator('header').evaluate((header) => header.clientHeight);

export const title = (page) => page.locator('header .title');
export const versions = (page) => page.locator('.version');

export async function waitForFiles(page, subject) {
  await title(page).filter({ hasText: subject }).waitFor();
  await page.waitForFunction(() => document.querySelector('.status').textContent === '');
}

export const selectedShas = (page) => page.locator('.version[aria-selected=true]')
  .evaluateAll((rows) => rows.map((row) => row.dataset.sha));

export const subjectOf = (mock, id, sha) => mock.repos.get(id).find(sha).subject;

// The pixels of a screenshot as numbers, 0xrrggbb, from the upper left corner.
export async function readPixels(page, clip) {
  const data = (await page.screenshot({ caret: 'initial', clip })).toString('base64');
  const canvasPage = await page.context().newPage();
  const { width, bytes } = await canvasPage.evaluate(async (source) => {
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
  await canvasPage.close();
  const image = Buffer.from(bytes, 'base64');
  return { width, pixels: Uint32Array.from({ length: image.length / 4 }, (_, i) => image.readUInt32BE(i * 4) >>> 8) };
}
