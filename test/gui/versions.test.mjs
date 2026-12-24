// The list of versions with a bar for each, as long as the whole repository was large.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkSquares, COLOURS, comparison, GUTTER, litRows, openGarden, pickOption, pickView, pointAtNothing, rgb, rowPlace, SCALES, selectedShas, setUp, subjectOf, THEMES,
  together, versions, waitForFiles,
} from './browser.mjs';

const shared = setUp();
const EPSILON = 0.04; // px: the browser keeps lengths in 1/64 px
const ROW = 6; // px from one bar to the next

const refreshed = (page) => page.locator('.refresh span').filter({ hasText: /^stan z/ }).waitFor();
const barsAreThere = (page) => page.locator('.version .part').first().waitFor({ state: 'attached' });
const pointedText = (page) => page.locator('.pointed > :first-child').textContent();
const aimedRows = (page) => versions(page).evaluateAll((rows) => rows.flatMap((row, index) => (row.classList.contains('aimed') ? [index] : [])));
const noteOnSizes = (page) => page.locator('#panel > .marked ~ .note'); // below the list; the one above it is about groups
const note = (page) => noteOnSizes(page).evaluate((element) => (element.checkVisibility() ? element.textContent : null));
const scrolled = (page) => page.locator('.versions').evaluate((list) => list.scrollTop);

// The size of each version from the newest, counted from the files that the mock server lists.
function sizesOf(repo) {
  const sizes = new Map(repo.sizes().sizes.map(({ sha, size }) => [sha, size]));
  return repo.versions().versions.map(({ sha }) => sizes.get(sha));
}

const inWords = (bytes) => (bytes === null ? 'wielkość nieznana'
  : bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`);

function when({ time }) {
  const date = new Date(time * 1000);
  const [day, month, hour, minute] = [date.getDate(), date.getMonth() + 1, date.getHours(), date.getMinutes()]
    .map((number) => String(number).padStart(2, '0'));
  return `${day}.${month}.${date.getFullYear()} ${hour}:${minute}`;
}

// Every row; those out of sight are drawn for the measurement.
const measure = async (page) => JSON.parse(await page.locator('.versions').evaluate((list, start) => {
  const { left } = list.getBoundingClientRect();
  const rows = [...list.querySelectorAll('.version')];
  const skipped = [...list.querySelectorAll('*')].filter((element) => getComputedStyle(element).contentVisibility === 'auto');
  skipped.forEach((element) => element.style.setProperty('content-visibility', 'visible'));
  const result = rows.map((row) => {
    const box = row.getBoundingClientRect();
    return {
      top: box.top + list.scrollTop,
      height: box.height,
      room: list.clientWidth - start - 8,
      texts: [...row.querySelectorAll('.subject, .details')].map((text) => text.getBoundingClientRect().height),
      detailsEnd: row.querySelector('.details').getBoundingClientRect().bottom - box.top,
      parts: [...row.querySelectorAll('.part')].map((part) => {
        const place = part.getBoundingClientRect();
        return { left: place.left - left, width: place.width, top: place.top - box.top, height: place.height };
      }),
    };
  });
  skipped.forEach((element) => element.style.removeProperty('content-visibility'));
  return JSON.stringify(result);
}, GUTTER.versions));

function checkBars(rows, sizes, { view, scale }) {
  assert.equal(rows.length, sizes.length);
  const max = Math.max(...sizes);
  let full = 0;
  rows.forEach((row, index) => {
    if (view === 'bars') {
      assert.deepEqual([row.height, row.top, row.texts], [ROW, rows[0].top + index * ROW, [0, 0]], `row ${index}: a bar alone`);
    } else assert.ok(row.texts.every((height) => height >= 16), `row ${index}: a subject and details`);

    assert.equal(row.parts.length, sizes[index] === null ? 0 : 1, `row ${index}`);
    if (sizes[index] === null) return;
    const [{ left, width, top, height }] = row.parts;
    assert.equal(left, GUTTER.versions, 'all bars start after the squares');
    assert.deepEqual([top, height], view === 'bars' ? [0, 5] : [row.detailsEnd + 2, 3], `row ${index}`);
    const expected = SCALES[scale](sizes[index], max) * row.room;
    assert.ok(Math.abs(width - expected) <= EPSILON, `row ${index}: ${width} instead of ${expected}`);
    if (sizes[index] === max) full += 1;
  });
  assert.ok(full >= 1, 'the largest version takes the whole width');
}

// Where a bar is on the screen.
const barPlace = (page, index) => page.locator('.versions').evaluate((list, i) => {
  const { left, top } = list.getBoundingClientRect();
  return { x: left, y: top - list.scrollTop + i * 6 + 3 };
}, index);

// Holds back every request for `address` until the returned function is called.
async function hold(page, address) {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(address, async (route) => {
    await held;
    await route.continue().catch(() => {}); // the page may have given it up
  });
  return release;
}

const threeSizes = (server) => {
  const repo = server.repos.get('meadow');
  repo.commit('A little', { 'a.txt': 1023 });
  repo.commit('A lot', { 'b.txt': 1024 ** 2 - 1024 });
  repo.commit('Less', { 'b.txt': null, 'c/d.txt': 31 * 1024 + 1024 - 1023 });
};

together('bars of versions', () => {
  test('a bar shows the whole repository, the largest version takes the whole width: both views and scales', async (t) => {
    const { mock, page, problems } = await shared.open(t);
    await waitForFiles(page, /./);
    await refreshed(page);
    await barsAreThere(page);
    const sizes = sizesOf(mock.repos.get('landscape'));
    assert.ok(new Set(sizes).size > 1000);
    for (const view of ['bars', 'names']) {
      await pickView(page, view);
      for (const scale of ['liniowa', 'log₂']) {
        await pickOption(page, scale);
        checkBars(await measure(page), sizes, { view, scale });
      }
    }
    // Both are remembered together with the choice made for files.
    await pickOption(page, 'liniowa');
    await page.reload();
    await waitForFiles(page, /./);
    await barsAreThere(page);
    checkBars(await measure(page), sizes, { view: 'names', scale: 'liniowa' });
    assert.deepEqual(problems, []);
  });

  test('lengths worked out by hand', async (t) => {
    const { page } = await shared.open(t, { address: '#repo=meadow', prepare: threeSizes });
    await waitForFiles(page, 'Less');
    await barsAreThere(page);
    const shares = async () => (await measure(page)).map(({ parts: [{ width }], room }) => Math.round((width / room) * 1e4) / 1e4);
    // 32 KB, 1 MB less one byte, 1 KB less one byte: 15, 20 and 10 doublings.
    assert.deepEqual(await shares(), [0.75, 1, 0.5]);
    await pickOption(page, 'liniowa');
    assert.deepEqual(await shares(), [0.0313, 1, 0.001]);
  });

  test('pointing with the mouse shows the subject, date, names and size, in the line for names of files', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t);
    await barsAreThere(page);
    const repo = mock.repos.get('garden');
    const list = repo.versions().versions;
    const sizes = sizesOf(repo);
    const place = await page.locator('.pointed').boundingBox();
    const expected = [
      '<b>Hostile</b> names<U+202E> and a subject that is much too long to fit into a single line of the panel'
        + `  ${list[0].sha.slice(0, 8)}  ${when(list[0])}  wielkość nieznana  6 zmienionych plików  tag v2.0.0  tag v2.0.0-<i>rc</i>`,
      `Try something on the side  ${list[1].sha.slice(0, 8)}  ${when(list[1])}  ${inWords(sizes[1])}  1 zmieniony plik  gałąź side`,
      `Zmień kilka plików: zażółć gęślą jaźń  ${list[2].sha.slice(0, 8)}  ${when(list[2])}  ${inWords(sizes[2])}  5 zmienionych plików`,
      `Start  ${list[3].sha.slice(0, 8)}  ${when(list[3])}  ${inWords(sizes[3])}  9 zmienionych plików  tag v1.0.0`,
    ];
    const inParts = (text, separator) => text.split(separator).filter((part) => !/zmienion/.test(part)).sort();
    for (const [index, text] of expected.entries()) {
      const { x, y } = await barPlace(page, index);
      for (const [at, line] of [[1, -3], [150, 0], [300, 2]]) { // the whole row, also next to the bar
        await page.mouse.move(x + at, y + line);
        assert.equal(await pointedText(page), text);
        assert.deepEqual(await aimedRows(page), [index]);
      }
      assert.deepEqual(await page.locator('.pointed').boundingBox(), place, 'the line is where names of files are');
      const label = await versions(page).nth(index).getAttribute('aria-label');
      assert.deepEqual(inParts(label, ', '), inParts(text, '  '), 'the same for a screen reader, without the number of files');
    }
    assert.equal(await page.locator('.pointed :is(b, i)').count(), 0);
    const bar = versions(page).nth(3).locator('.part');
    assert.equal(await bar.evaluate((part) => getComputedStyle(part).backgroundColor), rgb(COLOURS.dark.accent), 'its bar stays as it is');
    assert.deepEqual(await litRows(page, 'versions'), [3]);

    // The place below the last bar, the list of files and the outside.
    const below = await barPlace(page, 10);
    await page.mouse.move(below.x + 100, below.y);
    assert.deepEqual([await pointedText(page), await aimedRows(page)], ['', []]);
    await page.mouse.move(below.x + 100, (await barPlace(page, 2)).y);
    assert.deepEqual(await aimedRows(page), [2]);
    const file = await rowPlace(page, 1);
    await page.mouse.move(file.x + 300, file.y);
    assert.deepEqual([await pointedText(page), await aimedRows(page)], ['empty.txt  0 B', []]);
    await pointAtNothing(page);
    assert.equal(await pointedText(page), '');

    // With names in the list the line has nothing to add; the version is still pointed at, for the files it changed.
    await pickView(page, 'names');
    await versions(page).nth(1).hover();
    assert.deepEqual(await aimedRows(page), [1]);
    assert.equal(await page.locator('.pointed').isVisible(), false);
    assert.deepEqual(problems, []);
  });

  test('pointing at a version does not move the files, however long its subject is', async (t) => {
    const { page } = await shared.open(t, {
      address: '#repo=meadow',
      prepare: (server) => {
        server.failRefresh = true;
        const repo = server.repos.get('meadow');
        repo.commit('Start', { 'README.md': 1000 });
        repo.commit('Keep the order of the list when two of its rows have the same size', { 'README.md': 1200 }, { tags: ['v1.0.0'] });
        repo.commit(`Explain everything ${'at length, '.repeat(300)}`, { 'README.md': 1250 });
        repo.commit('Short', { 'README.md': 1300 });
      },
    });
    await waitForFiles(page, 'Short');
    await barsAreThere(page);
    const top = () => page.locator('.files').evaluate((list) => list.getBoundingClientRect().top);
    for (const width of [1440, 1100, 900]) {
      await page.setViewportSize({ width, height: 900 });
      await pointAtNothing(page);
      const before = await top();
      for (const [index, size] of [[0, '1.3 KB'], [1, '1.2 KB'], [2, '1.2 KB'], [3, '1000 B']]) {
        await versions(page).nth(index).hover();
        assert.equal(await top(), before, `${width} px, version ${index}`);
        assert.ok((await pointedText(page)).includes(`  ${size}  1 zmieniony plik`));
        const [line, details] = await page.evaluate(() => ['.pointed', '.pointed .size']
          .map((name) => document.querySelector(name).getBoundingClientRect().right));
        assert.ok(details <= line, 'the date and the size are never cut');
      }
    }
  });

  test('moving with keys shows the same, and a resting pointer does not take over', async (t) => {
    const { mock, page, problems } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, repo.find(repo.head).subject);
    await barsAreThere(page);
    const list = repo.versions().versions;
    const sizes = sizesOf(repo);
    const check = async (index) => {
      assert.deepEqual(await aimedRows(page), [index]);
      const text = await pointedText(page);
      assert.ok(text.startsWith(`${list[index].subject}  ${list[index].sha.slice(0, 8)}  `) && text.includes(`  ${inWords(sizes[index])}  `), text);
      const { top, bottom, view } = await versions(page).nth(index).evaluate((row) => ({
        ...row.getBoundingClientRect().toJSON(), view: row.closest('.versions').getBoundingClientRect().toJSON(),
      }));
      assert.ok(top >= view.top && bottom <= view.bottom, `row ${index} is in sight`);
    };
    const { x, y } = await barPlace(page, 40);
    await page.mouse.move(x + 100, y);
    await check(40);
    await versions(page).first().focus();
    await check(0);
    await page.keyboard.press('ArrowDown');
    await check(1);
    await page.keyboard.press('End');
    await page.waitForTimeout(150); // the browser tells what came under the pointer
    await check(list.length - 1);
    await page.keyboard.press('ArrowUp');
    await check(list.length - 2);
    await page.keyboard.press('Home');
    await page.waitForTimeout(150);
    await check(0);
    await page.mouse.move(x + 101, y);
    await check(40);
    // The wheel gives the word back to the pointer.
    await page.keyboard.press('ArrowDown');
    await check(1);
    await page.mouse.wheel(0, 60);
    await page.waitForFunction(() => document.querySelectorAll('.version')[50].classList.contains('aimed'));
    await check(50);
    assert.deepEqual(problems, []);
  });

  test('the line in the header names what was pointed at last', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t);
    await barsAreThere(page);
    // With keys: a file, then a version, which is opened.
    await page.locator('.files').focus(); // the first file
    await page.keyboard.press('ArrowDown');
    assert.equal(await pointedText(page), 'empty.txt  0 B');
    await versions(page).first().focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await waitForFiles(page, 'Zmień');
    assert.match(await pointedText(page), /^Zmień .* 34\.3 KB {2}5 zmienionych plików$/);
    // The mouse on a file, the focus still on a version; sizes that come do not change the line.
    const { x, y } = await rowPlace(page, 0);
    await page.mouse.move(x + 300, y);
    assert.equal(await pointedText(page), 'empty.txt  0 B');
    mock.failRefresh = false;
    mock.repos.get('garden').commitUpstream('News', { 'news.txt': 5 });
    await page.getByText('odśwież', { exact: true }).evaluate((button) => button.click());
    await page.waitForFunction(() => document.querySelectorAll('.version .part').length === 3 && document.querySelectorAll('.version').length === 5);
    assert.equal(await pointedText(page), 'empty.txt  0 B');
    // From the file straight to the version with the focus.
    const place = await versions(page).nth(3).boundingBox();
    await page.mouse.move(place.x + 200, place.y + 3);
    assert.match(await pointedText(page), /^Zmień /);
    assert.deepEqual(problems, []);
  });

  test('two versions are chosen with the squares, or with Shift and a click anywhere on the row', async (t) => {
    const { mock, page, problems } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    const shas = mock.repos.get('landscape').versions().versions.map(({ sha }) => sha);
    await waitForFiles(page, subjectOf(mock, 'landscape', shas[0]));
    const click = async (index, at) => {
      const { x, y } = await barPlace(page, index);
      await page.mouse.click(x + at, y);
    };
    const chosen = async (...indexes) => assert.deepEqual(await selectedShas(page), indexes.map((index) => shas[index]));
    await click(12, 200);
    await chosen(12);
    await waitForFiles(page, subjectOf(mock, 'landscape', shas[12]));
    await click(13, 14); // the first square of the very next one
    await chosen(12, 13);
    await waitForFiles(page, '→');
    await checkSquares(page, { versions: { rows: [11, 12, 13, 14], height: 5, picked: [12, 13], lit: [13] } });
    await click(13, 2); // the whole strip on the left does the same, up to the bars
    await chosen(12);
    await waitForFiles(page, subjectOf(mock, 'landscape', shas[12]));
    await click(13, 35);
    await chosen(12, 13);
    await click(13, 26); // the second square
    await chosen(12);
    await waitForFiles(page, subjectOf(mock, 'landscape', shas[12]));

    const withKey = async (key, index) => {
      await page.keyboard.down(key);
      await click(index, 250);
      await page.keyboard.up(key);
    };
    await withKey('Shift', 70);
    await chosen(12, 70);
    await waitForFiles(page, '→');
    for (const key of ['Control', 'Meta']) for (const index of [70, 40]) {
      await withKey(key, index);
      await chosen(12, 70); // that takes away the files which the version changed
    }
    const files = comparison(mock.repos.get('landscape'), shas[70], shas[12]);
    assert.equal(await page.locator('.file').count(), files.filter(({ status }) => status !== 'same').length);
    await click(30, 38);
    await chosen(30);
    assert.deepEqual(problems, []);
  });

  for (const view of ['bars', 'names']) test(`a click that slips to the next version takes the one it began on: ${view}`, async (t) => {
    const { mock, page } = await shared.open(t, { view, prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, /./);
    const shas = mock.repos.get('landscape').versions().versions.map(({ sha }) => sha);
    const press = async (index, at, isDown) => {
      const { x, y, height } = await versions(page).nth(index).boundingBox();
      const [from, to] = isDown ? [y + height - 1, y + height] : [y, y - 1]; // over the edge of the row
      await page.mouse.move(x + at, from);
      await page.mouse.down();
      await page.mouse.move(x + at, to);
      await page.mouse.up();
    };
    await press(5, 100, true);
    assert.deepEqual(await selectedShas(page), [shas[5]]);
    await press(7, 14, false); // the first square
    assert.deepEqual(await selectedShas(page), [shas[5], shas[7]]);
    // Further away it is not a click on any of them.
    const [from, to] = [await versions(page).nth(1).boundingBox(), await versions(page).nth(3).boundingBox()];
    await page.mouse.move(from.x + 100, from.y + 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 100, to.y + 2);
    await page.mouse.up();
    assert.deepEqual(await selectedShas(page), [shas[5], shas[7]]);
  });

  test('the list does not move under the pointer', async (t) => {
    const { mock, page } = await shared.open(t);
    await waitForFiles(page, /./);
    await refreshed(page);
    await barsAreThere(page);
    await page.locator('.versions').evaluate((list) => { list.scrollTop = 6 * 700; });
    const place = () => page.locator('.versions').evaluate((list) => {
      const { top, bottom } = list.getBoundingClientRect();
      return { top, bottom, scrolled: list.scrollTop, row: list.querySelectorAll('.version')[720].getBoundingClientRect().top };
    });
    const before = await place();
    for (const index of [705, 720, 721, 760, 730]) {
      const { x, y } = await barPlace(page, index);
      await page.mouse.move(x + 100, y);
      assert.deepEqual(await aimedRows(page), [index]);
      assert.deepEqual(await place(), before, `pointing at ${index}`);
      await page.mouse.click(x + 100, y);
      await waitForFiles(page, subjectOf(mock, 'landscape', mock.repos.get('landscape').versions().versions[index].sha));
      assert.deepEqual(await place(), before, `choosing ${index}`);
    }
    // Neither with news from the remote: the versions in sight stay, the new ones come above them.
    mock.repos.get('landscape').commitUpstream('One more', { 'one.txt': 1 });
    mock.repos.get('landscape').commitUpstream('A giant', { 'giant.bin': 64 * 1024 ** 2 });
    const [row] = await aimedRows(page);
    const { y } = await barPlace(page, row);
    await page.getByText('odśwież', { exact: true }).evaluate((button) => button.click());
    await page.waitForFunction(() => document.querySelectorAll('.version').length === 2002);
    await page.waitForTimeout(200);
    assert.deepEqual(await aimedRows(page), [row + 2]);
    assert.equal((await barPlace(page, row + 2)).y, y);
    checkBars(await measure(page), sizesOf(mock.repos.get('landscape')), { view: 'bars', scale: 'log₂' });
  });

  test('the same versions stay in sight when the view changes', async (t) => {
    const { page } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, /./);
    const first = () => page.locator('.versions').evaluate((list) => {
      const { top } = list.getBoundingClientRect();
      return [...list.querySelectorAll('.version')].findIndex((row) => row.getBoundingClientRect().bottom > top);
    });
    for (const index of [0, 500, 1500]) {
      await page.locator('.versions').evaluate((list, top) => { list.scrollTop = top; }, index * ROW);
      await pickView(page, 'names');
      assert.equal(await first(), index);
      await pickView(page, 'bars');
      assert.equal(await first(), index);
      assert.equal(await scrolled(page), index * ROW);
    }
  });

  for (const view of ['bars', 'names']) test(`a new scale does not move the list of versions: ${view}`, async (t) => {
    const { page } = await shared.open(t, { view, prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, /./);
    const list = page.locator('.versions');
    await list.evaluate((element) => { element.scrollTop = 1003; });
    await pickOption(page, 'liniowa');
    assert.equal(await list.evaluate((element) => element.scrollTop), 1003);
  });

  test('the chosen version stays in sight when the view changes', async (t) => {
    const { page } = await shared.open(t, {
      address: '#repo=meadow',
      prepare: (server) => {
        server.failRefresh = true;
        for (let i = 0; i < 100; i += 1) server.repos.get('meadow').commit(`Change ${i}`, { 'a.txt': 1000 + i });
      },
    });
    await waitForFiles(page, 'Change 99');
    const isSeen = (index) => versions(page).nth(index).evaluate((row) => {
      const [box, list] = [row, row.closest('.versions')].map((element) => element.getBoundingClientRect());
      return box.top >= list.top && box.bottom <= list.bottom;
    });
    await versions(page).nth(60).click();
    for (const view of ['names', 'bars', 'names']) {
      await pickView(page, view);
      assert.ok(await isSeen(60), view);
    }
  });

  test('a new view or scale changes only what depends on it', async (t) => {
    const { page } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, /./);
    await barsAreThere(page);
    const changesAfter = async (option) => {
      await page.evaluate(() => {
        window.changes = new Set();
        window.observer = new MutationObserver((records) => records.forEach(({ type, attributeName, target }) => (
          window.changes.add(type === 'attributes' ? `${attributeName} of ${target.classList[0]}` : type))));
        window.observer.observe(document.querySelector('.versions'), { subtree: true, childList: true, attributes: true });
      });
      await pickOption(page, option);
      return page.evaluate(() => { window.observer.disconnect(); return [...window.changes].sort(); });
    };
    assert.deepEqual(await changesAfter('tak'), ['data-view of versions', 'style of versions']);
    assert.deepEqual(await changesAfter('liniowa'), ['style of part']);
    assert.deepEqual(await changesAfter('nie'), ['data-view of versions', 'style of versions']);
  });

  test('a very long history', async (t) => {
    const { page } = await shared.open(t);
    await waitForFiles(page, /./);
    const error = await page.evaluate(async () => {
      const list = (await import('/versions.mjs')).createVersionList(() => {}, () => {});
      try {
        list.setVersions(Array.from({ length: 130_000 }, (_, i) => (
          { sha: i.toString(16).padStart(40, '0'), subject: '', time: 0, tags: [], branch: null })));
        return null;
      } catch (thrown) {
        return String(thrown);
      }
    });
    assert.equal(error, null);
  });

  test('a version of unknown size has no bar and says so, and a note counts such versions', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t);
    await barsAreThere(page);
    const garden = mock.repos.get('garden');
    const sizes = sizesOf(garden);
    assert.deepEqual(sizes.map((size) => size === null), [true, false, false, false]);
    checkBars(await measure(page), sizes, { view: 'bars', scale: 'log₂' });
    assert.match(await note(page), /^bez znanej wielkości: 1 z 4 wersji, /);
    assert.equal(await noteOnSizes(page).evaluate((element) => getComputedStyle(element).color), 'rgb(125, 125, 125)');
    await versions(page).first().hover();
    assert.match(await pointedText(page), / {2}wielkość nieznana {2}/);
    await pickView(page, 'names');
    checkBars(await measure(page), sizes, { view: 'names', scale: 'log₂' });
    assert.match(await note(page), /^bez znanej wielkości: 1 z 4 wersji, /, 'in both views');

    // A repository with everything known says nothing, also before that is known.
    const release = await hold(page, '**/landscape/sizes');
    await page.locator('.repos').getByText('landscape').click();
    await page.locator('.file').nth(100).waitFor();
    assert.equal(await page.locator('.version .part').count(), 0);
    assert.equal(await note(page), null);
    release();
    await barsAreThere(page);
    assert.equal(await note(page), null);
    await page.locator('.repos').getByText('meadow').click();
    await page.getByText('to repo nie ma jeszcze żadnej wersji').waitFor();
    assert.equal(await note(page), null);

    // The contents came: after a refresh there is nothing left to tell.
    mock.failRefresh = false;
    for (const commit of garden.commits) commit.unknown = [];
    await page.locator('.repos').getByText('garden').click();
    await page.waitForFunction(() => document.querySelectorAll('.version .part').length === 4);
    assert.equal(await note(page), null);
    checkBars(await measure(page), sizesOf(garden), { view: 'names', scale: 'log₂' });
    assert.deepEqual(problems, []);
  });

  test('the note about unknown sizes takes no room from what is above it', async (t) => {
    const { page } = await shared.open(t, {
      address: '#repo=garden', prepare: (server) => { server.failRefresh = true; server.delay('/sizes', 500); },
    });
    await versions(page).first().waitFor();
    await page.setViewportSize({ width: 1440, height: 500 });
    await page.locator('.settings').getByText('skróty').click();
    const look = () => page.evaluate(() => {
      const repos = document.querySelector('.repos');
      return [document.querySelector('.version').getBoundingClientRect().top, repos.clientHeight, repos.scrollHeight > repos.clientHeight];
    });
    const before = await look();
    await noteOnSizes(page).filter({ hasText: 'bez znanej wielkości' }).waitFor();
    assert.deepEqual(await look(), before);
    const [list, note, settings] = await page.evaluate(() => ['.versions', '#panel > .marked ~ .note', '.settings']
      .map((name) => document.querySelector(name).getBoundingClientRect().toJSON()));
    assert.ok(list.height >= 80 && note.top >= list.bottom && settings.bottom <= 500);
  });

  for (const theme of THEMES) test(`a version without a bar is marked when it is pointed at: ${theme}`, async (t) => {
    const { page } = await shared.open(t, {
      theme,
      address: '#repo=meadow',
      prepare: (server) => {
        server.failRefresh = true;
        const repo = server.repos.get('meadow');
        repo.commit('Nothing', {});
        repo.commit('Unknown', { 'a.bin': 1 }, { unknown: ['a.bin'] });
        repo.commit('Known', { 'a.bin': 5000 });
      },
    });
    await waitForFiles(page, 'Known');
    await barsAreThere(page);
    const check = (lit, message) => checkSquares(page, { versions: { rows: [0, 1, 2], height: 5, picked: [0], lit } }, message);
    for (const index of [1, 2]) { // of unknown size, and without any files
      await pointAtNothing(page);
      await check([], 'nothing');
      await versions(page).nth(index).hover();
      await check([index], 'mouse');
      await pointAtNothing(page);
      await versions(page).nth(index - 1).focus();
      await page.keyboard.press('ArrowDown');
      await check([index], 'keyboard');
      await page.evaluate(() => document.activeElement.blur());
      await check([], 'nothing again');
    }
  });

  test('a version opened in a clone without file contents gets its bar at once', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t);
    const note = noteOnSizes(page);
    await note.filter({ hasText: '1 z 4 wersji' }).waitFor();
    const garden = mock.repos.get('garden');
    garden.find(garden.head).unknown = []; // the server fetches the contents when the version is opened
    await versions(page).nth(2).click();
    await waitForFiles(page, 'Zmień');
    await versions(page).nth(0).click();
    await waitForFiles(page, 'Hostile');
    await versions(page).nth(0).locator('.part').waitFor({ state: 'attached' });
    assert.equal(await note.isVisible(), false);
    assert.match(await versions(page).nth(0).getAttribute('aria-label'), /, 51\.4 KB$/);
    assert.match(await page.locator('header .facts').innerText(), /całe repo: 51\.4 KB/);
    assert.deepEqual(problems, []);
  });

  test('also when it was opened before the sizes came, and they are asked for only when something may be new', async (t) => {
    const { mock, page } = await shared.open(t, { address: '#repo=meadow', prepare: (server) => { server.failRefresh = true; } });
    await page.getByText('to repo nie ma jeszcze żadnej wersji').waitFor();
    const [answered, held] = [Promise.withResolvers(), Promise.withResolvers()];
    let isFirst = true;
    await page.route('**/garden/sizes', async (route) => { // an answer that is on its way while files are fetched
      if (!isFirst) return route.continue();
      isFirst = false;
      const response = await route.fetch();
      answered.resolve();
      await held.promise;
      return route.fulfill({ response });
    });
    await page.locator('.repos').getByText('garden').click();
    await waitForFiles(page, 'Hostile');
    await answered.promise;
    const asked = () => mock.requests.filter((request) => request.endsWith('/garden/sizes')).length;
    assert.equal(asked(), 1);
    const garden = mock.repos.get('garden');
    garden.find(garden.head).unknown = [];
    await versions(page).nth(2).click();
    await waitForFiles(page, 'Zmień');
    await versions(page).nth(0).click();
    await waitForFiles(page, 'Hostile');
    assert.equal(asked(), 1);
    held.resolve();
    await versions(page).nth(0).locator('.part').waitFor({ state: 'attached' });
    assert.equal(asked(), 2);
    await versions(page).nth(3).click();
    await waitForFiles(page, 'Start');
    await versions(page).nth(1).locator('.check').click();
    await waitForFiles(page, '→');
    await page.goBack();
    await waitForFiles(page, 'Start');
    await page.waitForTimeout(100);
    assert.equal(asked(), 2, 'all sizes are known, and the versions are the same');
  });

  test('without any known size there are no bars, and everything else works', async (t) => {
    const { page, problems } = await openGarden(shared, t, {
      prepare: (server) => {
        server.failRefresh = true;
        server.repos.get('garden').commits[0].unknown = ['README.md'];
      },
    });
    await noteOnSizes(page).filter({ hasText: 'bez znanej wielkości: 4 z 4 wersji' }).waitFor();
    assert.equal(await page.locator('.version .part').count(), 0);
    await versions(page).nth(3).click();
    await waitForFiles(page, 'Start');
    assert.match(await pointedText(page), /^Start .* {2}wielkość nieznana {2}/);
    assert.deepEqual(problems, []);
  });

  test('when sizes cannot be had, the list works without them and says why there are no bars', async (t) => {
    const { mock, page, problems } = await openGarden(shared, t, {
      prepare: (server) => {
        server.failRefresh = true;
        server.fail('/sizes', 500, 'internal');
      },
    });
    assert.equal(await page.locator('.version .part').count(), 0);
    assert.match(await noteOnSizes(page).innerText(), /błąd serwera/);
    await versions(page).nth(2).click();
    await waitForFiles(page, 'Zmień');
    assert.match(await pointedText(page), /^Zmień .* {2}\d\d\.\d\d\.\d{4} \d\d:\d\d {2}5 zmienionych plików$/, 'nothing about the size');
    mock.fail('/sizes');
    mock.failRefresh = false;
    await page.getByText('odśwież', { exact: true }).click();
    await barsAreThere(page);
    assert.doesNotMatch(await noteOnSizes(page).innerText(), /błąd/);
    assert.deepEqual(problems, []);
  });

  test('sizes that come late do not hold up the files, nor appear in another repository', async (t) => {
    const { mock, page, problems } = await shared.open(t, { address: '#repo=meadow', prepare: (server) => { server.failRefresh = true; } });
    await page.getByText('to repo nie ma jeszcze żadnej wersji').waitFor();
    const open = (name) => page.locator('.repos').getByText(name).click();
    const releaseFirst = await hold(page, '**/landscape/sizes');
    await open('landscape');
    await page.locator('.file').nth(100).waitFor();
    assert.equal(await page.locator('.version .part').count(), 0);
    const { x, y } = await barPlace(page, 1);
    await page.mouse.move(x + 100, y);
    const before = await pointedText(page);
    assert.match(before, /\d\d:\d\d {2}6 zmienionych plików {2}gałąź try\/other-colours-of-the-sky$/);
    releaseFirst();
    await barsAreThere(page);
    const size = inWords(sizesOf(mock.repos.get('landscape'))[1]);
    assert.equal(await pointedText(page), before.replace('  6 zmienionych', `  ${size}  6 zmienionych`), 'the line follows');

    // Another repository is opened before they come; it has none of its own, because it cannot be read.
    const releaseSecond = await hold(page, '**/garden/sizes');
    await open('garden');
    await waitForFiles(page, 'Hostile');
    mock.fail('meadow/versions', 500, 'internal');
    await open('meadow');
    await page.locator('.title').getByText('błąd serwera').waitFor();
    releaseSecond();
    await page.waitForTimeout(300);
    assert.equal(await note(page), null);
    assert.deepEqual(problems, []);
  });

  test('a session that ended while sizes were asked for brings the password form', async (t) => {
    const { mock, page } = await shared.open(t, { prepare: (server) => server.fail('/sizes', 401, 'unauthorized') });
    await page.locator('main input[type=password]').waitFor();
    assert.equal(await versions(page).count(), 0);
    assert.equal(await note(page), null);
    mock.fail('/sizes');
    await page.locator('main input').fill(mock.password);
    await page.locator('main input').press('Enter');
    await waitForFiles(page, /./);
    await barsAreThere(page);
  });
});

together('the size of the whole repository in the header', () => {
  const facts = async (page) => (await page.locator('header .facts > :not(.legend)').allTextContents()).filter(Boolean);

  test('one version, in both views, the same as its bar says', async (t) => {
    const { mock, page, problems } = await shared.open(t);
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, repo.find(repo.head).subject);
    await barsAreThere(page);
    for (const index of [0, 1500]) {
      const { sha } = repo.versions().versions[index];
      await versions(page).nth(index).click();
      await waitForFiles(page, subjectOf(mock, 'landscape', sha));
      const bytes = sizesOf(repo)[index];
      assert.equal((await facts(page))[4], `całe repo: ${inWords(bytes)}`);
      assert.ok((await versions(page).nth(index).getAttribute('aria-label')).endsWith(`, ${inWords(bytes)}`));
      assert.ok(!(await facts(page)).some((text) => text.includes('bez znanej wielkości')), 'nothing is unknown');
    }
    await pickView(page, 'names');
    assert.equal((await facts(page))[4], `całe repo: ${inWords(sizesOf(repo)[1500])}`);
    assert.deepEqual(problems, []);
  });

  test('a comparison has both sizes, whichever files are shown', async (t) => {
    const { mock, page } = await openGarden(shared, t);
    const sizes = sizesOf(mock.repos.get('garden'));
    await versions(page).nth(2).click();
    await waitForFiles(page, 'Zmień');
    await versions(page).nth(3).locator('.check').click();
    await waitForFiles(page, '→');
    const total = `całe repo: ${inWords(sizes[3])} → ${inWords(sizes[2])}`;
    for (const option of ['różnice', 'wszystkie', 'tak', 'największe', 'liniowa']) {
      await pickOption(page, option);
      assert.equal((await facts(page))[4], total, option);
    }
    assert.ok(!(await facts(page)).some((text) => text.includes('bez znanej wielkości')));
  });

  test('with unknown sizes it is the least it can be, and the files without them are counted', async (t) => {
    const { page } = await openGarden(shared, t, {
      prepare: (server) => {
        server.failRefresh = true;
        const garden = server.repos.get('garden');
        garden.commit('More unknown', { 'a.bin': 1, 'b.bin': 2, 'README.md': 1500 }, { unknown: ['a.bin', 'b.bin'] });
        garden.commit('Hostile again', { 'a.bin': null });
      },
    });
    const known = 35860 - 700 + 5000 + 300 + 12000 + 80 + 90 + 500; // of the side branch only side.txt is not here
    assert.ok((await facts(page)).includes(`całe repo: co najmniej ${inWords(known)}`));
    assert.ok((await facts(page)).some((text) => text.startsWith('bez znanej wielkości: 2 pliki')));
    await versions(page).nth(4).locator('.check').click();
    await waitForFiles(page, '→');
    assert.ok((await facts(page)).includes(`całe repo: ${inWords(35860 - 700)} → co najmniej ${inWords(known)}`), 'each on its own');
    assert.ok((await facts(page)).some((text) => text.startsWith('bez znanej wielkości: 2 pliki')));
    await versions(page).nth(4).click();
    await waitForFiles(page, 'Zmień');
    assert.ok((await facts(page)).includes(`całe repo: ${inWords(35860 - 700)}`));
    assert.ok(!(await facts(page)).some((text) => text.includes('bez znanej wielkości')), 'gone with the last of them');
  });

  test('an unknown file that did not change is counted in a comparison, too', async (t) => {
    const { page } = await openGarden(shared, t, {
      prepare: (server) => { server.failRefresh = true; server.repos.get('garden').commit('Hostile, continued', { 'README.md': 1100 }); },
    });
    await versions(page).nth(1).locator('.check').click();
    await waitForFiles(page, '→');
    for (const scope of ['różnice', 'wszystkie']) {
      await pickOption(page, scope);
      assert.ok((await facts(page))[4].startsWith('całe repo: co najmniej'));
      assert.ok((await facts(page)).includes('bez znanej wielkości: 1 plik, brak treści w klonie'), scope);
    }
  });
});
