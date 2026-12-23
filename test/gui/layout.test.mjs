import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setUp, together, THEMES, versions, waitForFiles, WIDTHS } from './browser.mjs';

const shared = setUp();
const EPSILON = 0.04; // px: the browser keeps lengths in 1/64 px

// The geometry of every file row, relative to the left edge of the view.
const measure = (page) => page.evaluate(() => {
  const list = document.querySelector('.files');
  const left = list.getBoundingClientRect().left;
  const number = (value) => Math.round(value * 1e4) / 1e4;
  const bar = (element) => [...element.children].map((part) => {
    const box = part.getBoundingClientRect();
    return { role: part.className, left: number(box.left - left), width: number(box.width), height: box.height };
  });
  return {
    width: list.clientWidth,
    rows: [...list.querySelectorAll('.file')].map((row) => {
      const [top, name, bottom] = row.children;
      const box = row.getBoundingClientRect();
      const rowText = name.querySelector('.directory, .base').getBoundingClientRect();
      return {
        path: [...name.querySelectorAll('.directory, .base')].map((part) => part.textContent).join(''),
        sign: name.querySelector('.sign')?.textContent ?? null,
        unknown: name.querySelector('.unknown')?.textContent ?? null,
        y: box.top,
        height: box.height,
        textLeft: number((name.querySelector('.sign') ?? name.firstElementChild).getBoundingClientRect().left - left),
        pathLeft: number(rowText.left - left),
        topGap: name.getBoundingClientRect().top - top.getBoundingClientRect().bottom,
        bottomGap: bottom.getBoundingClientRect().top - name.getBoundingClientRect().bottom,
        nameHeight: name.getBoundingClientRect().height,
        top: bar(top),
        bottom: bar(bottom),
      };
    }),
  };
});

function near(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) <= EPSILON, `${message}: ${actual} instead of ${expected}`);
}

function checkRows({ width, rows }, files, expectedParts) {
  assert.equal(rows.length, files.length);
  const known = files.flatMap((file) => expectedParts(file) ?? []).map((part) => part.to);
  const max = Math.max(...known);
  const scales = { top: (size) => Math.log2(size + 1) / Math.log2(max + 1), bottom: (size) => size / max };
  const pitch = rows[1].y - rows[0].y;
  let full = 0;

  rows.forEach((row, index) => {
    const file = files[index];
    assert.equal(row.path, file.path);
    assert.equal(row.height, rows[0].height, 'equal heights');
    assert.equal(row.y, rows[0].y + index * pitch, 'equal distances');
    assert.equal(row.nameHeight, 14, 'a name takes one line');
    assert.ok(row.topGap >= 0 && row.bottomGap >= 0, 'lines do not cover the name');
    assert.equal(row.textLeft, (file.path.split('/').length - 1) * 16, 'indent');

    const expected = expectedParts(file);
    assert.equal(row.unknown, expected ? null : 'brak treści');
    for (const [name, scale] of Object.entries(scales)) {
      const drawn = row[name];
      assert.deepEqual(drawn.map((part) => part.role), (expected ?? []).map((part) => part.role), file.path);
      drawn.forEach((part, i) => {
        near(part.left, scale(expected[i].from) * width, `${file.path} ${name} start`);
        near(part.width, (scale(expected[i].to) - scale(expected[i].from)) * width, `${file.path} ${name} length`);
        assert.equal(part.height, 2);
      });
      if (drawn.length) assert.equal(drawn[0].left, 0, 'lines start at the left edge');
    }
    if (expected?.at(-1).to === max) {
      full += 1;
      for (const line of [row.top, row.bottom]) near(line.at(-1).left + line.at(-1).width, width, 'the largest file');
    }
  });
  assert.ok(full >= 1, 'the largest file takes the whole width');
  assert.ok(pitch - rows[0].height > 4, 'a gap between rows');
}

const inOneVersion = (file) => (file.size === null ? null : [{ role: 'accent', from: 0, to: file.size }]);

function inComparison({ status, fromSize, toSize }) {
  if (status === 'added') return toSize === null ? null : [{ role: 'added', from: 0, to: toSize }];
  if (status === 'removed') return [{ role: 'removed', from: 0, to: fromSize }];
  if (status === 'same') return [{ role: 'muted', from: 0, to: toSize }];
  const [low, high] = [Math.min(fromSize, toSize), Math.max(fromSize, toSize)];
  if (low === high) return [{ role: 'accent', from: 0, to: low }];
  return [{ role: 'accent', from: 0, to: low }, { role: toSize > fromSize ? 'added' : 'removed', from: low, to: high }];
}

together('layout', () => {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      test(`one version: ${theme}, ${width} px`, async (t) => {
        const { mock, page, problems } = await shared.open(t, { theme, width });
        const repo = mock.repos.get('landscape');
        await waitForFiles(page, repo.find(repo.head).subject);
        const { files } = repo.files(repo.head);
        checkRows(await measure(page), files, inOneVersion);

        const facts = await page.locator('.facts').innerText();
        assert.match(facts, new RegExp(`${repo.head.slice(0, 8)}[^]*${files.length} plik[^]*największy plik: 20,0 MB`));
        assert.ok(await page.locator('header').evaluate((header) => header.clientHeight) <= 60, 'at most two lines');

        const background = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
        assert.equal(background, theme === 'dark' ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)');
        assert.equal(await page.locator('#panel').evaluate((panel) => panel.offsetWidth), 320);

        await page.setViewportSize({ width: width - 137, height: 700 });
        checkRows(await measure(page), files, inOneVersion);
        assert.deepEqual(problems, []);
      });

      test(`comparison: ${theme}, ${width} px`, async (t) => {
        const { mock, page, problems } = await shared.open(t, { theme, width });
        const repo = mock.repos.get('landscape');
        await waitForFiles(page, repo.find(repo.head).subject);
        const older = repo.versions().versions[300].sha;
        await versions(page).nth(300).locator('.check').click();
        await waitForFiles(page, '→');

        const { files } = repo.compare(older, repo.head);
        const different = files.filter((file) => file.status !== 'same');
        const shown = await measure(page);
        checkRows(shown, different, inComparison);
        const signs = { added: '+', removed: '−', changed: '~', same: '' };
        shown.rows.forEach((row, index) => {
          assert.equal(row.sign, signs[different[index].status]);
          near(row.pathLeft - row.textLeft, shown.rows[0].pathLeft - shown.rows[0].textLeft, 'a constant gap for the sign');
        });
        assert.ok(await page.locator('header').evaluate((header) => header.clientHeight) <= 60, 'at most two lines');
        const [from, to] = await page.locator('.side').allInnerTexts();
        assert.ok(from.startsWith(older.slice(0, 8)) && to.startsWith(repo.head.slice(0, 8)), 'older → newer');
        for (const status of ['added', 'removed', 'changed']) {
          const count = files.filter((file) => file.status === status).length;
          assert.match(await page.locator(`.facts .${status}`).innerText(), new RegExp(`^.${count} `));
        }

        await page.getByText('wszystkie', { exact: true }).click();
        checkRows(await measure(page), files, inComparison);
        assert.match(await page.locator('.facts').innerText(), /największy plik: 20,0 MB/);
        assert.deepEqual(problems, []);
      });
    }
  }

  test('every kind of change, and unknown sizes', async (t) => {
    const { mock, page } = await shared.open(t, { address: '#repo=garden' });
    const repo = mock.repos.get('garden');
    await waitForFiles(page, 'Hostile');
    const one = await measure(page);
    assert.equal(one.rows.find((row) => row.path === 'not-downloaded.bin').unknown, 'brak treści');
    assert.deepEqual(one.rows.find((row) => row.path === 'empty.txt').top.map((part) => part.width), [0]);

    await versions(page).nth(3).locator('.check').click();
    await waitForFiles(page, '→');
    await page.getByText('wszystkie', { exact: true }).click();
    const { files } = repo.compare(repo.commits[0].sha, repo.head);
    const { rows, width } = await measure(page);
    assert.equal(rows.length, files.length);
    const row = (path) => rows[files.findIndex((file) => file.path === path)];
    assert.deepEqual(row('grows.txt').bottom.map((part) => part.role), ['accent', 'added']);
    near(row('grows.txt').bottom[0].width, width * (1024 / 16384), 'common part');
    near(row('grows.txt').bottom[1].width, width * (3072 / 16384), 'difference');
    assert.deepEqual(row('shrinks.txt').top.map((part) => part.role), ['accent', 'removed']);
    assert.deepEqual(row('old.txt').top.map((part) => part.role), ['removed']);
    assert.deepEqual(row('README.md').top.map((part) => part.role), ['muted']);
  });

  test('hostile names are text in one row, not cut and not wrapped', async (t) => {
    const { page, problems } = await shared.open(t, { address: '#repo=garden', width: 900 });
    await waitForFiles(page, '<b>Hostile</b> names<U+202E> and a subject');
    const { rows } = await measure(page);
    const paths = rows.map((row) => row.path);
    assert.ok(paths.includes('<img src=x onerror="document.title=1">.html'));
    assert.ok(paths.includes('docs/line↵break<U+0007>.txt'));
    assert.ok(paths.includes('docs/spaces at the end␣␣'));
    assert.ok(paths.includes('docs/<U+202E>txt.exe'));
    assert.ok(rows.every((row) => row.height === rows[0].height && row.nameHeight === 14));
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

test('3000 files are on the screen within half a second of the answer', async (t) => {
  const { mock, page } = await shared.open(t);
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
