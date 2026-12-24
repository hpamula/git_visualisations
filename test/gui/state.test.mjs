// What stays true when answers come late, in another order or not at all, and when the choice changes meanwhile.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { compareGroups } from '../../public/compare.mjs';
import { createHistory } from '../../public/history.mjs';
import { largest, orders } from '../../public/scale.mjs';
import { strings } from '../../public/strings.mjs';
import { FakeRepo } from '../support/mock-server.mjs';
import {
  eventually, pickOption, pointAtNothing, rowPlace, selectedShas, setUp, title, together, versions, waitForFiles,
} from './browser.mjs';

const shared = setUp();

const GROUPS = 'porównanie grup repo';
const often = 'często zmieniane';

// Three repositories with the same README.md, an app.mjs of their own and a file that only one of them has. The
// app changes more often than anything else.
function addRepos(server) {
  for (const [id, size] of [['north', 4000], ['south', 5000], ['east', 6000]]) {
    const repo = new FakeRepo(id);
    server.repos.set(id, repo);
    repo.commit(`${id} begins`, { 'README.md': 1000, 'app.mjs': size, [`only-${id}.txt`]: 300 }, { contents: { 'README.md': 'readme' } });
    repo.commit(`${id} changes the app`, { 'app.mjs': size + 100 });
    repo.commit(`${id} changes the app again`, { 'app.mjs': size + 200 });
  }
}

// Refreshing fails unless told otherwise, so nothing is drawn again by itself.
const open = (t, { prepare, canRefresh = false, ...options } = {}) => shared.open(t, {
  address: '#repo=south&g1=north&g2=south',
  prepare: (server) => { server.failRefresh = !canRefresh; addRepos(server); prepare?.(server); },
  ...options,
});

const repoButton = (page, repo) => page.locator('.repos').getByText(repo, { exact: true });
const groupButton = (page, repo, group) => page.getByRole('button', { name: `${repo}, grupa ${group}`, exact: true });
const refreshButton = (page) => page.getByText('odśwież', { exact: true });
const refreshStatus = (page) => page.locator('.refresh span').innerText();
const status = (page) => page.locator('header .status').textContent();
const hash = (page) => page.evaluate(() => location.hash);
const pointedText = (page) => page.locator('.pointed > :first-child').textContent();
const paths = (page) => page.locator('.file').evaluateAll((rows) => rows.map((row) => row.ariaLabel.replace(/^[+−~] |, .*$/g, '')));
const shasOf = (mock, id) => mock.repos.get(id).versions().versions.map(({ sha }) => sha);
const touched = (page, list) => page.locator(`${list} .touched`).count();
const progress = (page) => page.locator('.progress').evaluate((line) => (line.checkVisibility() ? line.style.width : null));
const returnToTab = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

async function logIn(mock, page) {
  await page.locator('main input').fill(mock.password);
  await page.locator('main input').press('Enter');
}

async function pointAtFile(page, path) {
  const { x, y } = await rowPlace(page, (await paths(page)).indexOf(path));
  await page.mouse.move(x + 300, y);
}

// Holds the answers for these addresses back until the returned function is called.
async function hold(page, pattern, options) {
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

// To be sure that something does not come: long enough for answers that are not held back.
const wait = (page) => page.waitForTimeout(300);



together('marks and texts', () => {
  test('marks follow the size of the list and of its rows', async (t) => {
    const { page, problems } = await open(t, { address: '#repo=landscape' });
    await waitForFiles(page, /./);
    const { x, y } = await rowPlace(page, 10);
    await page.mouse.click(x + 300, y);
    await pointAtNothing(page);
    // Where the marks are and where they should be, in px from the top of the list.
    const marks = (list, row) => page.locator(list).evaluate((element, selector) => {
      const { clientHeight, scrollHeight, nextElementSibling } = element;
      const rows = [...element.querySelectorAll(selector)];
      const places = rows.flatMap((one, index) => (one.classList.contains('touched') ? [Math.round((index / rows.length) * (clientHeight - 2))] : []));
      return {
        marks: [...nextElementSibling.children].map((mark) => mark.offsetTop),
        expected: scrollHeight > clientHeight ? [...new Set(places)] : [],
      };
    }, row);
    const arePlaced = async (list, row) => {
      const { marks: actual, expected } = await marks(list, row);
      return actual.length > 0 && String(actual) === String(expected);
    };
    await eventually(() => arePlaced('.versions', '.version'), true);
    await page.getByText('skróty', { exact: true }).click();
    await eventually(() => arePlaced('.versions', '.version'), true, 'less room for the list');
    await page.setViewportSize({ width: 1440, height: 700 });
    await eventually(() => arePlaced('.versions', '.version'), true, 'a lower window');

    // Rows of another height may be too many for the list, or few enough.
    await page.getByText('wyczyść', { exact: true }).click();
    await repoButton(page, 'garden').click();
    await waitForFiles(page, 'Hostile');
    await page.setViewportSize({ width: 1440, height: 500 });
    const few = () => marks('.files', '.file');
    await versions(page).nth(2).focus();
    await page.keyboard.press('ArrowUp');
    await eventually(() => touched(page, '.files'), 0);
    await page.keyboard.press('ArrowDown');
    await eventually(() => touched(page, '.files'), 4);
    assert.deepEqual((await few()).marks, []);
    for (let i = 0; i < 24; i += 1) await page.keyboard.press('+');
    assert.ok(await arePlaced('.files', '.file'), JSON.stringify(await few()));
    await page.keyboard.press('0');
    assert.deepEqual((await few()).marks, []);
    assert.deepEqual(problems, []);
  });

  test('„wczytuję…” next to a subject does not move the list', async (t) => {
    const { page } = await open(t, { address: '#repo=long', prepare: (server) => {
      const repo = new FakeRepo('long');
      server.repos.set('long', repo);
      for (let length = 40; length <= 90; length += 5) repo.commit('Change of some words '.repeat(5).slice(0, length), { 'a.txt': length });
    } });
    await waitForFiles(page, /./);
    const top = () => page.locator('.files').evaluate((list) => list.getBoundingClientRect().top);
    const count = await versions(page).count();
    for (let index = 1; index < count; index += 1) {
      const before = await top();
      const release = await hold(page, '**/files/*');
      await versions(page).nth(index).click();
      assert.equal(await status(page), 'wczytuję…');
      assert.equal(await top(), before, `after version ${index - 1}`);
      await release();
      await waitForFiles(page, /./);
    }
  });

  test('a file that changed once in a thousand commits did change', () => {
    assert.equal(strings.rate([{ group: 1, changed: 1, existed: 5000 }]), 'zmieniany w poniżej 0.1% commitów (1 z 5000)');
    assert.equal(strings.rate([{ group: 1, changed: 0, existed: 5000 }]), 'zmieniany w 0% commitów (0 z 5000)');
    assert.equal(strings.rate([{ group: 1, changed: 1, existed: 2000 }]), 'zmieniany w 0.1% commitów (1 z 2000)');
  });

  test('the list of shortcuts tells what is different when groups are compared', () => {
    const { keys } = strings.shortcutGroups.find(({ name }) => name === 'wersje');
    assert.match(new Map(keys).get('spacja'), /grup/);
  });
});

// ---- Pure functions

const EMPTY = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391'; // what git calls the contents of every empty file

test('empty files say nothing about each other, also when their size is not known', () => {
  const files = compareGroups([
    { group: 1, files: [{ path: 'a', id: EMPTY, size: null }] }, { group: 2, files: [{ path: 'b', id: EMPTY, size: null }] },
  ]);
  assert.deepEqual(files.map(({ path, twin }) => [path, twin]), [['a', null], ['b', null]]);
});

test('files whose names only look the same are compared each with its own', () => {
  const files = (...ids) => ids.map((id) => ({ path: 'caf\ufffd.txt', id, size: 4 }));
  const look = (one, other) => compareGroups([{ group: 1, files: one }, { group: 2, files: other }])
    .map(({ path, status, copies }) => [path, status, copies.length]);
  assert.deepEqual(look(files('x', 'y'), files('x', 'y')), [['caf\ufffd.txt', 'same', 2], ['caf\ufffd.txt', 'same', 2]]);
  assert.deepEqual(look(files('x', 'y'), files('x')), [['caf\ufffd.txt', 'same', 2], ['caf\ufffd.txt', 'removed', 1]]);
});

test('a copy of unknown size does not hide the size of the others', () => {
  const file = (path, ...sizes) => ({ path, status: 'changed', copies: sizes.map((size, side) => ({ side, group: side + 1, size })) });
  const files = [file('a', 10, 20), file('b', 9000, null), file('c', null, null), file('d', null, 15)];
  assert.equal(largest(files), 9000);
  assert.deepEqual(orders.size(files).map(({ path }) => path), ['b', 'a', 'd', 'c']);
});

test('looking at many versions does not fill the memory', () => {
  const names = Array.from({ length: 3000 }, (_, index) => `file-${index}`);
  const commits = Array.from({ length: 300 }, (_, index) => ({
    sha: `sha-${index}`, parents: index ? [`sha-${index - 1}`] : [], added: index ? [] : names.map((_name, at) => at), changed: index ? [index] : [], removed: [],
  }));
  const history = createHistory({ paths: names, commits: commits.toReversed() });
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc');
  const used = () => { collect(); return process.memoryUsage().heapUsed / 1024 ** 2; };
  history.counts('sha-299', 'file-1');
  const before = used();
  for (const { sha } of commits) history.counts(sha, 'file-1');
  assert.ok(used() - before < 10, `${used() - before} MB`);
  assert.deepEqual(history.counts('sha-299', 'file-1'), { changed: 1, existed: 300 });
});
