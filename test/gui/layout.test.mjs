// The view with names: frames around them, from the left edge.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  headerHeight, inComparison, inOneVersion, pickOption, readPixels, SCALES, setUp, together, THEMES, versions, waitForFiles, WIDTHS,
} from './browser.mjs';

const shared = setUp();
const EPSILON = 0.04; // px: the browser keeps lengths in 1/64 px

// The geometry of every file row, relative to the left edge of the view. Groups out of sight are drawn
// for the measurement, which is much faster; it must not change their place or size.
const measure = async (page) => JSON.parse(await page.evaluate(() => {
  const list = document.querySelector('.files');
  const left = list.getBoundingClientRect().left;
  const number = (value) => Math.round(value * 1e4) / 1e4;
  const groups = [...list.children];
  const boxes = () => JSON.stringify([list.scrollWidth, ...groups.map((group) => group.getBoundingClientRect())]);
  const skipped = boxes();
  groups.forEach((group) => group.style.setProperty('content-visibility', 'visible'));
  const steady = boxes() === skipped;
  const result = {
    steady,
    width: list.clientWidth,
    rows: [...list.querySelectorAll('.file')].map((row) => {
      const box = row.getBoundingClientRect();
      const name = row.querySelector('.name');
      const nameBox = name.getBoundingClientRect();
      const texts = [...name.querySelectorAll('.directory, .base')];
      return {
        path: texts.map((text) => text.textContent).join(''),
        sign: name.querySelector('.sign')?.textContent ?? null,
        unknown: name.querySelector('.unknown')?.textContent ?? null,
        y: box.top,
        height: box.height,
        rowLeft: number(box.left - left),
        nameLeft: number(nameBox.left - left),
        pathLeft: number(texts[0].getBoundingClientRect().left - left),
        nameTop: nameBox.top - box.top,
        nameHeight: nameBox.height,
        parts: [...row.querySelectorAll('.part')].map((part) => {
          const partBox = part.getBoundingClientRect();
          return {
            role: part.className.replace('part ', ''),
            left: number(partBox.left - left),
            width: number(partBox.width),
            top: partBox.top - box.top,
            height: partBox.height,
          };
        }),
      };
    }),
  };
  groups.forEach((group) => group.style.removeProperty('content-visibility'));
  return JSON.stringify(result); // one string: Playwright is slow at handing over thousands of objects
}));

function near(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) <= EPSILON, `${message}: ${actual} instead of ${expected}`);
}

function checkRows({ steady, width, rows }, files, expectedParts, scale) {
  assert.ok(steady, 'groups out of sight take exactly their place');
  assert.equal(rows.length, files.length);
  const max = Math.max(...files.flatMap((file) => expectedParts(file) ?? []).map((part) => part.to));
  const length = (size) => SCALES[scale](size, max) * width;
  let full = 0;
  let thin = 0;

  rows.forEach((row, index) => {
    const file = files[index];
    assert.equal(row.path, file.path);
    assert.equal(row.height, 24, 'equal heights, with the 4 px below the bar');
    assert.equal(row.y, rows[0].y + index * 24, 'no gaps between rows');
    assert.equal(row.rowLeft, 0);
    assert.equal(row.nameLeft, 6 + (file.path.split('/').length - 1) * 16, 'indent');
    assert.deepEqual([row.nameTop, row.nameHeight], [1, 18], 'the name is inside its bar, between the walls');

    const expected = expectedParts(file);
    assert.equal(row.unknown, expected ? null : 'brak treści');
    assert.deepEqual(row.parts.map((part) => part.role), (expected ?? []).map((part) => part.role), file.path);
    row.parts.forEach((part, i) => {
      const { from, to } = expected[i];
      near(part.left, length(from), `${file.path} start`);
      near(part.width, length(to) - length(from), `${file.path} length`);
      assert.deepEqual([part.top, part.height], [0, 20], 'equal bars, 4 px apart');
      if (part.width > 0 && part.width < 1) thin += 1;
    });
    if (expected) assert.equal(row.parts[0].left, 0, 'bars start at the left edge');
    if (expected?.at(-1).to === max) {
      full += 1;
      near(row.parts.at(-1).left + row.parts.at(-1).width, width, 'the largest file');
    }
  });
  assert.ok(full >= 1, 'the largest file takes the whole width');
  return { thin };
}

const megabytes = (files, side) => (files.reduce((sum, file) => sum + file[side], 0) / 1024 ** 2).toFixed(1);

together('layout', () => {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      test(`one version: ${theme}, ${width} px`, async (t) => {
        const { mock, page, problems } = await shared.open(t, { theme, width, view: 'names' });
        const repo = mock.repos.get('landscape');
        await waitForFiles(page, repo.find(repo.head).subject);
        const { files } = repo.files(repo.head);
        checkRows(await measure(page), files, inOneVersion, 'log₂');

        const facts = (await page.locator('header .facts').innerText()).split('\n');
        assert.deepEqual([facts[0], ...facts.slice(3, 6)],
          [repo.head.slice(0, 8), `${files.length} plików`, `całe repo: ${megabytes(files, 'size')} MB`, 'największy plik: 20.0 MB']);
        assert.ok(await headerHeight(page) <= (width === 1440 ? 60 : 96), 'two lines, in a narrow window four');

        const background = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
        assert.equal(background, theme === 'dark' ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)');
        assert.equal(await page.locator('#panel').evaluate((panel) => panel.offsetWidth), 320);

        await pickOption(page, 'liniowa');
        const { thin } = checkRows(await measure(page), files, inOneVersion, 'liniowa');
        assert.ok(thin > 1000, 'typical files are thinner than a pixel: no minimum');
        await page.setViewportSize({ width: width - 137, height: 700 });
        checkRows(await measure(page), files, inOneVersion, 'liniowa');
        assert.deepEqual(problems, []);
      });

      test(`comparison: ${theme}, ${width} px`, async (t) => {
        const { mock, page, problems } = await shared.open(t, { theme, width, view: 'names' });
        const repo = mock.repos.get('landscape');
        await waitForFiles(page, repo.find(repo.head).subject);
        const older = repo.versions().versions[300].sha;
        await versions(page).nth(300).locator('.check').click();
        await waitForFiles(page, '→');

        const { files } = repo.compare(older, repo.head);
        const different = files.filter((file) => file.status !== 'same');
        const shown = await measure(page);
        checkRows(shown, different, inComparison, 'log₂');
        const signs = { added: '+', removed: '−', changed: '~' };
        const gap = shown.rows[0].pathLeft - shown.rows[0].nameLeft;
        assert.ok(gap > 10);
        shown.rows.forEach((row, index) => {
          assert.equal(row.sign, signs[different[index].status]);
          near(row.pathLeft - row.nameLeft, gap, 'a constant gap for the sign');
        });
        assert.ok(await headerHeight(page) <= (width === 1440 ? 60 : 114), 'two lines, in a narrow window five, two of them with switches');
        const total = `całe repo: ${megabytes(files, 'fromSize')} MB → ${megabytes(files, 'toSize')} MB`;
        await page.locator('header .facts').getByText(total, { exact: true }).waitFor();
        const [from, to] = await page.locator('.side').allInnerTexts();
        assert.ok(from.startsWith(older.slice(0, 8)) && to.startsWith(repo.head.slice(0, 8)), 'older → newer');
        for (const status of ['added', 'removed', 'changed']) {
          const count = files.filter((file) => file.status === status).length;
          assert.match(await page.locator(`header .facts .${status}`).innerText(), new RegExp(`^.${count} `));
        }

        await pickOption(page, 'liniowa');
        checkRows(await measure(page), different, inComparison, 'liniowa');
        await page.getByText('wszystkie', { exact: true }).click();
        const all = await measure(page);
        checkRows(all, files, inComparison, 'liniowa');
        all.rows.forEach((row) => near(row.pathLeft - row.nameLeft, gap, 'the same gap without a sign'));
        assert.match(await page.locator('header .facts').innerText(), /największy plik: 20\.0 MB/);
        await page.locator('header .facts').getByText(total, { exact: true }).waitFor(); // the files not shown before counted, too
        await pickOption(page, 'log₂');
        checkRows(await measure(page), files, inComparison, 'log₂');
        assert.deepEqual(problems, []);
      });
    }
  }

  test('every kind of change, and unknown sizes', async (t) => {
    const { mock, page } = await shared.open(t, { view: 'names', address: '#repo=garden' });
    const repo = mock.repos.get('garden');
    await waitForFiles(page, 'Hostile');
    await pickOption(page, 'liniowa');
    const one = await measure(page);
    const unknown = one.rows.find((row) => row.path === 'not-downloaded.bin');
    assert.deepEqual([unknown.unknown, unknown.parts], ['brak treści', []]);
    assert.deepEqual(one.rows.find((row) => row.path === 'empty.txt').parts.map((part) => part.width), [0]);

    await versions(page).nth(3).locator('.check').click();
    await waitForFiles(page, '→');
    await page.getByText('wszystkie', { exact: true }).click();
    const { files } = repo.compare(repo.commits[0].sha, repo.head);
    const { rows, width } = await measure(page);
    assert.equal(rows.length, files.length);
    const partsOf = (path) => rows[files.findIndex((file) => file.path === path)].parts;
    const roles = (path) => partsOf(path).map((part) => part.role);
    assert.deepEqual(roles('grows.txt'), ['accent', 'added']);
    near(partsOf('grows.txt')[0].width, width * (1024 / 16384), 'common part');
    near(partsOf('grows.txt')[1].width, width * (3072 / 16384), 'difference');
    assert.deepEqual(roles('shrinks.txt'), ['accent', 'removed']);
    assert.deepEqual(roles('old.txt'), ['removed']);
    assert.deepEqual(roles('rewritten.txt'), ['accent']);
    assert.deepEqual(roles('README.md'), ['muted']);
    assert.deepEqual(roles('src/index.mjs'), ['ext2']);

    await page.setViewportSize({ width: 900, height: 900 });
    const cut = await page.locator('.side .mono').evaluateAll((shas) => shas.some((sha) => {
      const [whole, side] = [sha.getBoundingClientRect(), sha.parentElement.getBoundingClientRect()];
      return whole.right > side.right + 1 || sha.scrollWidth > sha.clientWidth + 1;
    }));
    assert.equal(cut, false, 'a long subject does not cut the other SHA');
    const short = await page.locator('.side .subject').first().evaluate((subject) => subject.scrollWidth <= subject.clientWidth);
    assert.ok(short, 'a long subject does not cut a short one');
  });

  test('the scale is chosen in the header and remembered', async (t) => {
    const { page, problems } = await shared.open(t, { view: 'names' });
    await waitForFiles(page, /./);
    const picked = () => page.locator('.options [aria-pressed=true]').filter({ visible: true }).allInnerTexts();
    const list = page.locator('.files');
    assert.deepEqual(await picked(), ['nazwy', 'foldery', 'log₂']);
    await list.evaluate((element) => { element.scrollTop = 4000; });
    await pickOption(page, 'liniowa');
    assert.equal(await list.evaluate((element) => element.scrollTop), 4000, 'the place stays');
    await page.reload();
    await waitForFiles(page, /./);
    assert.deepEqual(await picked(), ['nazwy', 'foldery', 'liniowa']);
    await versions(page).nth(2).locator('.check').click();
    await waitForFiles(page, '→');
    assert.deepEqual(await picked(), ['różnice', 'nazwy', 'foldery', 'liniowa']);
    await page.evaluate(() => localStorage.setItem('git-visualisations.scale', 'constructor'));
    await page.reload();
    await waitForFiles(page, '→');
    assert.deepEqual(await picked(), ['różnice', 'nazwy', 'foldery', 'log₂']);
    assert.deepEqual(problems, []);
  });

  // What is painted: walls of 1 px, a hole that is gone under 2 px, letters that nothing crosses.
  test('frames on the screen', async (t) => {
    // A failed refresh, because a successful one would draw the rows again.
    const { page } = await shared.open(t, { view: 'names', address: '#repo=garden', prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, 'Hostile');
    await page.getByText('nie udało się odświeżyć').waitFor();
    await waitForFiles(page, 'Hostile');
    const sizes = [1, 1.6, 2, 2.3, 2.49, 2.5, 3, 3.5, 40.3];
    const differences = [1, 1.6, 12]; // after a common part of 10 px
    await page.evaluate((rows) => rows.forEach(({ widths, nameLeft }, index) => {
      const file = document.querySelectorAll('.file')[index];
      file.querySelectorAll('.part').forEach((part) => part.remove());
      file.prepend(...widths.map((width, i) => {
        const part = document.createElement('span');
        part.className = `part ${i ? 'removed' : 'accent'}`;
        part.style.width = `${width}px`;
        return part;
      }));
      file.querySelector('.name').style.left = `${nameLeft}px`;
    }), [
      ...sizes.map((size) => ({ widths: [size], nameLeft: size === sizes.at(-1) ? 30 : 100 })), // crosses the last one
      ...differences.map((size) => ({ widths: [10, size], nameLeft: 100 })),
    ]);
    const box = await page.locator('.files').boundingBox();
    const { width, pixels } = await readPixels(page, { x: box.x, y: box.y, width: 60, height: (sizes.length + differences.length) * 24 });
    const columns = Array.from({ length: 60 }, (_, x) => x);
    const painted = (colour, index, y) => columns.filter((x) => pixels[(index * 24 + y) * width + x] === colour);
    const accent = (index, y) => painted(0x4da3ff, index, y);
    sizes.forEach((size, index) => {
      const end = Math.round(size);
      const whole = columns.slice(0, end);
      assert.deepEqual(accent(index, 0), whole, `upper wall of ${size} px`);
      assert.deepEqual(accent(index, 19), whole, `lower wall of ${size} px`);
      assert.deepEqual(accent(index, 20), [], 'a gap below');
      const walls = size === sizes.at(-1) ? [0] : [...new Set([0, end - 1])];
      for (const y of [1, 10, 18]) assert.deepEqual(accent(index, y), walls, `inside of ${size} px, line ${y}`);
    });
    differences.forEach((size, i) => {
      const index = sizes.length + i;
      const end = 10 + Math.round(size);
      assert.deepEqual(accent(index, 0), columns.slice(0, 10));
      assert.deepEqual(accent(index, 10), [0, 9], 'the common part has both walls');
      assert.deepEqual(painted(0xff6b6b, index, 0), columns.slice(10, end), `difference of ${size} px`);
      assert.deepEqual(painted(0xff6b6b, index, 10), [...new Set([10, end - 1])], 'the difference has its own walls');
    });
  });

  test('the view scrolls sideways exactly as far as the longest name', async (t) => {
    const names = {
      'plain Latin that fits': `${'a'.repeat(73)}.md`,
      Cyrillic: 'документы/отчёты/ежеквартальный-отчёт-за-год.txt',
      'joined emoji': `${'👨‍👩‍👧'.repeat(12)}.txt`,
      'wide signs': `${'\u2705'.repeat(80)}.txt`,
      'very wide signs': `docs/${'\u2e3b'.repeat(20)}.txt`,
      'long Latin': `docs/${'long-'.repeat(40)}.txt`,
    };
    const { page } = await shared.open(t, {
      width: 900,
      view: 'names',
      address: '#repo=meadow',
      prepare: ({ repos }) => Object.entries(names).forEach(([subject, path], index) => repos.get('meadow')
        .commit(subject, { [Object.values(names)[index - 1] ?? 'none']: null, [path]: 100 })),
    });
    for (const subject of Object.keys(names).reverse()) {
      await versions(page).filter({ hasText: subject }).first().click();
      await waitForFiles(page, subject);
      const { view, scroll, end } = await page.evaluate(() => {
        const list = document.querySelector('.files');
        const right = document.querySelector('.name').getBoundingClientRect().right + list.scrollLeft;
        return { view: list.clientWidth, scroll: list.scrollWidth, end: right - list.getBoundingClientRect().left };
      });
      assert.ok(scroll >= end - 0.5, `${subject}: the whole name can be reached`);
      assert.ok(scroll <= Math.max(view, end + 2), `${subject}: ${scroll} px for a name of ${end} px in ${view} px`);
    }
  });

  test('directories written from right to left keep their order', async (t) => {
    const { page } = await shared.open(t, {
      view: 'names', address: '#repo=meadow', prepare: ({ repos }) => repos.get('meadow').commit('Right to left', { 'אבג/דהו/file.txt': 5 }),
    });
    await waitForFiles(page, 'Right to left');
    const [first, second] = await page.locator('.segment').evaluateAll((parts) => parts.map((part) => part.getBoundingClientRect().left));
    assert.ok(first < second);
    assert.equal(await page.locator('.name').innerText(), 'אבג/דהו/file.txt');
  });

  test('hostile names are text in one row, not cut and not wrapped', async (t) => {
    const { page, problems } = await shared.open(t, { view: 'names', address: '#repo=garden', width: 900 });
    await waitForFiles(page, '<b>Hostile</b> names<U+202E> and a subject');
    const { rows } = await measure(page);
    const paths = rows.map((row) => row.path);
    assert.ok(paths.includes('<img src=x onerror="document.title=1">.html'));
    assert.ok(paths.includes('docs/line↵break<U+0007>.txt'));
    assert.ok(paths.includes('docs/spaces at the end␣␣'));
    assert.ok(paths.includes('docs/<U+202E>txt.exe'));
    assert.ok(rows.every((row) => row.height === rows[0].height && row.nameHeight === 18));
    assert.equal(await page.locator('.files img, .files b, header b, header u, .versions i').count(), 0);

    const list = page.locator('.files');
    await list.evaluate((element) => { element.scrollLeft = 1e6; });
    const end = await page.locator('.base').filter({ hasText: 'very-long-name' }).evaluate((element) =>
      element.getBoundingClientRect().right - element.closest('.files').getBoundingClientRect().right);
    assert.ok(end <= 1, 'the end of a long name can be scrolled to');
    assert.match(await page.title(), /^garden/);
    assert.deepEqual(problems, []);
  });
});

for (const view of ['bars', 'names']) test(`3000 files are on the screen within half a second of the answer: ${view}`, async (t) => {
  const { mock, page } = await shared.open(t, { view });
  const repo = mock.repos.get('landscape');
  await waitForFiles(page, repo.find(repo.head).subject);
  const { sha } = repo.versions().versions[3];
  assert.ok(repo.files(sha).files.length >= 3000);
  const elapsed = await page.evaluate((chosen) => new Promise((resolve) => {
    const old = document.querySelector('.file');
    const observer = new MutationObserver(() => {
      if (document.querySelector('.file') === old) return;
      observer.disconnect();
      requestAnimationFrame(() => setTimeout(() => { // after the frame is painted
        const answer = performance.getEntriesByType('resource').findLast((entry) => entry.name.includes(chosen));
        resolve(performance.now() - answer.responseEnd);
      }));
    });
    observer.observe(document.querySelector('.files'), { childList: true });
    document.querySelector(`[data-sha="${chosen}"]`).click();
  }), sha);
  assert.equal(await page.locator('.file').count(), repo.files(sha).files.length);
  t.diagnostic(`${Math.round(elapsed)} ms`);
  assert.ok(elapsed < 500, `${elapsed} ms`);
});
