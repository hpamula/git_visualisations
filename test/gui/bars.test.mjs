// The default view, without descriptions: thin bars with an indent, coloured by extension, and the name of the one
// pointed at.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkSquares, colorOf, COLOURS, comparison, GUTTER, headerHeight, hold, inComparison, inOneVersion, nextFrame, openGardenComparison, pickOption,
  pickView, pointAtNothing, readPixels, rgb, roleOf, rowPlace, SCALES, setUp, together, THEMES, versions, waitForFiles, WIDTHS,
} from './browser.mjs';

const shared = setUp();
const EPSILON = 0.04; // px: the browser keeps lengths in 1/64 px
const INDENT = 16;
const SLOT = 6; // px from one bar to the next

// The geometry and colours of every row; groups out of sight are drawn for the measurement.
const measure = async (page) => JSON.parse(await page.evaluate(() => {
  const list = document.querySelector('.files');
  const { left } = list.getBoundingClientRect();
  const groups = [...list.children];
  groups.forEach((group) => group.style.setProperty('content-visibility', 'visible'));
  const result = {
    width: list.clientWidth,
    height: list.scrollHeight,
    rows: [...list.querySelectorAll('.file')].map((row) => {
      const box = row.getBoundingClientRect();
      return {
        top: box.top,
        height: box.height,
        left: box.left - left,
        width: box.width,
        parts: [...row.querySelectorAll('.part')].map((part) => {
          const { left: start, right, top, height } = part.getBoundingClientRect();
          return { left: start - left, right: right - left, top: top - box.top, height, colour: getComputedStyle(part).backgroundColor };
        }),
      };
    }),
  };
  groups.forEach((group) => group.style.removeProperty('content-visibility'));
  return JSON.stringify(result);
}));

function near(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) <= EPSILON, `${message}: ${actual} instead of ${expected}`);
}

function checkBars({ width, height, rows }, files, expectedParts, scale, theme) {
  const step = expectedParts === inComparison ? 2 * SLOT + 2 : SLOT; // a comparison has two bars in a row
  assert.equal(rows.length, files.length);
  assert.equal(height, files.length * step);
  const expected = files.map(expectedParts);
  const max = Math.max(...expected.flat().map(({ size }) => size));
  const value = (size) => SCALES[scale](size, max);
  const start = (file) => GUTTER.files + (file.path.split('/').length - 1) * INDENT;
  // One multiplier for all: the largest with which no bar crosses the right edge.
  const multiplier = Math.min(...files.flatMap((file, index) => expected[index].map(({ size }) => (width - start(file)) / value(size))));
  assert.ok(multiplier > 0 && multiplier <= width + EPSILON);

  let furthest = 0;
  rows.forEach((row, index) => {
    const file = files[index];
    assert.deepEqual([row.left, row.width, row.height], [0, width, step], 'a row reacts along the whole width');
    assert.equal(row.top, rows[0].top + index * step);
    assert.equal(row.parts.length, expected[index].length, file.path);
    row.parts.forEach((part, i) => {
      const { role, size, at, span } = expected[index][i];
      near(part.left, start(file), `${file.path} start`);
      near(part.right, start(file) + multiplier * value(size), `${file.path} end`);
      assert.ok(part.right <= width + EPSILON, 'nothing sticks out');
      assert.deepEqual([part.top, part.height], [at * SLOT, span * (SLOT - 1)], file.path); // twice as high is exactly that
      assert.equal(part.colour, rgb(COLOURS[theme][role]), file.path);
      furthest = Math.max(furthest, part.right);
    });
  });
  near(furthest, width, 'the bar that reaches furthest ends at the right edge');
  return multiplier;
}

const pointedText = (page) => page.locator('.pointed > :first-child').innerText();
const pointedRows = (page) => page.locator('.file').evaluateAll((rows) =>
  rows.flatMap((row, index) => (row.id === 'pointed' ? [index] : [])));

together('bars', () => {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      test(`one version: ${theme}, ${width} px`, async (t) => {
        const { mock, page, problems } = await shared.open(t, { theme, width });
        const repo = mock.repos.get('landscape');
        await waitForFiles(page, repo.find(repo.head).subject);
        const { files } = repo.files(repo.head);
        assert.equal(await page.locator('.name').count(), 0, 'bars alone are the default');
        const inLog = checkBars(await measure(page), files, inOneVersion, 'log₂', theme);
        await pickOption(page, 'liniowa');
        const inLinear = checkBars(await measure(page), files, inOneVersion, 'liniowa', theme);

        const first = await page.locator('.file').first().elementHandle();
        await page.setViewportSize({ width: width - 137, height: 700 });
        await nextFrame(page);
        const narrower = checkBars(await measure(page), files, inOneVersion, 'liniowa', theme);
        assert.ok(narrower < inLinear);
        assert.ok(await first.evaluate((row) => row.isConnected), 'a new width does not rebuild the rows');
        await pickOption(page, 'log₂');
        assert.ok(checkBars(await measure(page), files, inOneVersion, 'log₂', theme) < inLog);
        assert.deepEqual(problems, []);
      });

      test(`comparison: ${theme}, ${width} px`, async (t) => {
        const { mock, page, problems } = await shared.open(t, { theme, width });
        const repo = mock.repos.get('landscape');
        await waitForFiles(page, repo.find(repo.head).subject);
        const older = repo.versions().versions[300].sha;
        await versions(page).nth(300).locator('.check').click();
        await waitForFiles(page, '→');
        const files = comparison(repo, older, repo.head);
        const different = files.filter((file) => file.status !== 'same');
        checkBars(await measure(page), different, inComparison, 'log₂', theme);
        await pickOption(page, 'liniowa');
        checkBars(await measure(page), different, inComparison, 'liniowa', theme);
        await pickOption(page, 'wszystkie');
        checkBars(await measure(page), files, inComparison, 'liniowa', theme);
        await pickOption(page, 'log₂');
        checkBars(await measure(page), files, inComparison, 'log₂', theme);

        const overlap = await page.evaluate(() => {
          const [what, options] = ['.what', '.options'].map((name) => document.querySelector(name).getBoundingClientRect());
          return what.right > options.left && what.bottom > options.top;
        });
        assert.equal(overlap, false, 'the switches do not cover the title');
        const gaps = await page.locator('.what').evaluate(({ children: [from, arrow, to] }) => (
          [[from, arrow], [arrow, to]].map(([a, b]) => b.getBoundingClientRect().left - a.getBoundingClientRect().right)));
        assert.deepEqual(gaps.map(Math.round), [8, 8], 'both versions stand next to the arrow');
        assert.deepEqual(problems, []);
      });
    }
  }

  test('a window too narrow for the indents gives no negative lengths', async (t) => {
    const { page, problems } = await shared.open(t, { width: 360 });
    await waitForFiles(page, /./);
    const check = async () => {
      const { width, rows } = await measure(page);
      assert.ok(width < 160, `${width}`);
      for (const { parts } of rows) for (const part of parts) assert.ok(part.right >= part.left);
      assert.equal(await page.locator('.files').evaluate((list) => list.style.getPropertyValue('--unit')), '0px');
    };
    await check();
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.waitForFunction(() => parseFloat(document.querySelector('.files').style.getPropertyValue('--unit')) > 100);
    await page.setViewportSize({ width: 325, height: 900 });
    await nextFrame(page);
    await check();
    assert.deepEqual(problems, []);
  });

  for (const theme of THEMES) {
    test(`what is painted: ${theme}`, async (t) => {
      const { page, files, indexOf } = await openGardenComparison(shared, t, { theme });
      await pointAtNothing(page);
      const box = await page.locator('.files').boundingBox();
      const step = 2 * SLOT + 2;
      const { width, pixels } = await readPixels(page, { x: box.x, y: box.y, width: 90, height: files.length * step });
      const column = (index, x) => Array.from({ length: step }, (_, y) => `#${pixels[(index * step + y) * width + x].toString(16).padStart(6, '0')}`);
      const { bg, muted, added, removed } = COLOURS[theme];
      const lines = (...counts) => counts.flatMap(([count, colour]) => Array(count).fill(colour));
      const nothing = lines([14, bg]);
      const start = GUTTER.files;
      assert.deepEqual(column(indexOf('grows.txt'), start), lines([5, removed], [1, bg], [5, added], [3, bg]), 'the older above the newer');
      assert.deepEqual(column(indexOf('grows.txt'), start - 1), nothing, 'the room before all bars');
      assert.deepEqual(column(indexOf('old.txt'), start), lines([5, removed], [9, bg]));
      assert.deepEqual(column(indexOf('src/new.mjs'), start + INDENT), lines([6, bg], [5, added], [3, bg]), 'the older has none');
      assert.deepEqual(column(indexOf('src/new.mjs'), start + INDENT - 1), nothing, 'an indent');
      assert.deepEqual(column(indexOf('README.md'), start), lines([10, muted], [4, bg]), 'unchanged: one bar, exactly twice as high');
      assert.deepEqual(column(indexOf('src/a/b/c/deep.mjs'), start + 4 * INDENT - 1), nothing);
      assert.deepEqual(column(indexOf('src/a/b/c/deep.mjs'), start + 4 * INDENT), lines([10, muted], [4, bg]));
      assert.deepEqual(column(indexOf('empty.txt'), start), nothing, 'an empty file has no bar');

      const empty = await rowPlace(page, indexOf('empty.txt'));
      await page.mouse.move(empty.x + 200, empty.y);
      await checkSquares(page, { files: { rows: [indexOf('empty.txt')], height: 11, lit: [indexOf('empty.txt')] } }, 'without a bar');
      const { right } = empty;
      const row = await readPixels(page, { x: box.x + start, y: box.y + indexOf('empty.txt') * step, width: right - box.x - start, height: step });
      assert.deepEqual([...new Set(row.pixels)], [parseInt(bg.slice(1), 16)], 'nothing but the square shows that it is pointed at');
    });
  }

  test('the bar of a file that is the same is exactly twice as high as another one, at every height', async (t) => {
    const { page, indexOf } = await openGardenComparison(shared, t);
    await pickOption(page, 'liniowa');
    const [same, changed] = ['README.md', 'grows.txt'].map(indexOf);
    const { x } = await page.locator('.files').boundingBox();
    // The lines of a row that are painted where its bars begin, as the lengths of their pieces.
    const pieces = async (index) => {
      const { top, height } = await page.locator('.file').nth(index).evaluate((row) => row.getBoundingClientRect().toJSON());
      const { pixels } = await readPixels(page, { x: x + GUTTER.files, y: top, width: 1, height });
      const found = [];
      pixels.forEach((colour, line) => {
        if (colour && pixels[line - 1] === colour) found[found.length - 1] += 1;
        else if (colour) found.push(1);
      });
      return found;
    };
    for (const [key, height] of [['0', 6], ['-', 5], ['-', 4], ['-', 3], ['-', 2], ['0', 6], ['+', 7], ['+', 8]]) {
      await page.keyboard.press(key);
      assert.deepEqual([await pieces(changed), await pieces(same)], [[height - 1, height - 1], [2 * (height - 1)]], `${height} px`);
    }
    for (let i = 0; i < 22; i += 1) await page.keyboard.press('+');
    assert.deepEqual([await pieces(changed), await pieces(same)], [[29, 29], [58]], '30 px');
  });

  test('pointing with the mouse shows the full name, along the whole row', async (t) => {
    const { page, files, indexOf, problems } = await openGardenComparison(shared, t);
    const height = await headerHeight(page);
    const top = (await page.locator('.files').boundingBox()).y;
    const expected = {
      'README.md': '  README.md  1000 B, identyczny',
      'empty.txt': '  empty.txt  0 B, identyczny',
      'grows.txt': '~ grows.txt  1.0 KB → 4.0 KB',
      'rewritten.txt': '~ rewritten.txt  2.0 KB → 2.0 KB',
      'old.txt': '− old.txt  2.9 KB',
      'src/new.mjs': '+ src/new.mjs  5.9 KB',
      'not-downloaded.bin': '+ not-downloaded.bin  brak treści',
      '<img src=x onerror="document.title=1">.html': '+ <img src=x onerror="document.title=1">.html  4.9 KB',
      'docs/line\nbreak\u0007.txt': '+ docs/line↵break<U+0007>.txt  300 B',
      [files.find((file) => file.path.includes('very-long')).path]: `+ docs/${'very-long-name-'.repeat(24)}end.txt  11.7 KB`,
    };
    // The gaps are margins, so the texts come one by one.
    const squeeze = (text) => text.replace(/\s+/g, ' ').trim();
    const shownName = async () => {
      const texts = await page.locator('.pointed > :first-child > *').evaluateAll((parts) => parts.map((part) => [part.className, part.textContent]));
      return texts.map(([kind, text]) => (kind === 'directory' ? text : `${text} `)).join('');
    };
    for (const [path, text] of Object.entries(expected)) {
      const { x, y, right } = await rowPlace(page, indexOf(path));
      for (const place of [x + 1, right]) {
        await page.mouse.move(place, y);
        assert.equal(squeeze(await shownName()), squeeze(text));
        assert.deepEqual(await pointedRows(page), [indexOf(path)]);
        assert.equal(await headerHeight(page), height, 'the header keeps its height');
        assert.equal((await page.locator('.files').boundingBox()).y, top);
      }
      const cut = await page.locator('.pointed').evaluate((line) => line.scrollWidth > line.clientWidth || line.scrollHeight > line.clientHeight);
      assert.equal(cut, false, 'the whole name is visible');
    }
    const grows = page.locator('.file').nth(indexOf('grows.txt'));
    const { x, y } = await rowPlace(page, indexOf('grows.txt'));
    for (const line of [-7, 6]) { // the first and the last line of the row
      await page.mouse.move(x + 5, y + line);
      assert.deepEqual(await pointedRows(page), [indexOf('grows.txt')], 'no gaps between rows');
    }
    assert.deepEqual(await grows.locator('.part').evaluateAll((parts) => parts.map((part) => getComputedStyle(part).backgroundColor)),
      ['removed', 'added'].map((role) => rgb(COLOURS.dark[role])), 'its bars stay as they are');

    await page.mouse.move(100, 500);
    assert.equal(await pointedText(page), '', 'leaving the list clears the line');
    assert.deepEqual(await pointedRows(page), []);
    assert.equal(await headerHeight(page), height);
    assert.equal(await page.locator('.pointed img').count(), 0);
    assert.deepEqual(problems, []);
  });

  // Names that leave gaps at the ends of lines: wide characters, and signs that usually do not begin a line.
  for (const [kind, paths] of Object.entries({
    ASCII: ['packages/website/src/components/navigation/sidebar/collapsible section  header.t s',
      'app/(shop)/[locale]/products/[[...slug]]/(..)gallery/[id]/[[...rest]]/page-of-one-photo.tsx'],
    'wide characters': ['packages/website/src/components/navigation/sidebar/collapsible-section-header.tsx',
      'docs/guide/開発者向けドキュメント/インストール手順と設定方法について/はじめにお読みください/最初の一歩.md'],
  })) {
    test(`the header keeps its height for any name at any width: ${kind}`, async (t) => {
      const { page } = await shared.open(t, {
        address: '#repo=meadow',
        prepare: ({ repos }) => repos.get('meadow').commit('Long names', Object.fromEntries(paths.map((path) => [path, 1000]))),
      });
      await waitForFiles(page, 'Long names');
      await page.locator('.refresh span').filter({ hasText: /^stan z/ }).waitFor();
      for (let width = 480; width <= 1280; width += 7) { // a character at a time
        await page.setViewportSize({ width, height: 900 });
        const heights = await page.evaluate(() => {
          const header = document.querySelector('header');
          document.querySelector('.files').dispatchEvent(new PointerEvent('pointerleave'));
          return [header.clientHeight, ...[...document.querySelectorAll('.file')].map((row) => {
            row.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
            return row.id === 'pointed' ? header.clientHeight : 'not pointed at';
          })];
        });
        assert.deepEqual(heights, Array(paths.length + 1).fill(heights[0]), `${width} px`);
      }
    });
  }

  test('nothing moves while files are loading', async (t) => {
    const { page } = await shared.open(t);
    await waitForFiles(page, /./);
    await page.locator('.refresh span').filter({ hasText: /^stan z/ }).waitFor();
    const places = () => page.evaluate(() => ['.files', '.options'].map((name) => {
      const { top, right } = document.querySelector(name).getBoundingClientRect();
      return [top, right];
    }));
    let isSeen = null; // the files wait until the places have been read
    await page.route('**/files/**', async (route) => {
      await isSeen.promise;
      await route.continue();
    });
    const check = async (width, target) => {
      isSeen = Promise.withResolvers();
      await page.setViewportSize({ width, height: 900 });
      const before = await places();
      await target.click();
      await page.getByText('wczytuję…').waitFor();
      assert.deepEqual(await places(), before, `${width} px`);
      isSeen.resolve();
      await waitForFiles(page, /./);
      assert.deepEqual(await places(), before, `${width} px, afterwards`);
    };
    // At 1920 px, a subject of 87 characters still has one line next to the switches.
    for (const [index, width] of [[1, 900], [2, 960], [3, 1100], [4, 1920]]) await check(width, versions(page).nth(index));
    await versions(page).nth(6).locator('.check').click();
    await waitForFiles(page, '→');
    for (const [index, width] of [900, 1060, 1100, 1600].entries()) await check(width, versions(page).nth(8 + 2 * index).locator('.check'));
  });

  test('in a low window the name is still in sight', async (t) => {
    const { page } = await shared.open(t, { address: '#repo=garden', width: 640 });
    await page.setViewportSize({ width: 640, height: 400 });
    await waitForFiles(page, 'Hostile');
    await page.locator('.files').focus();
    await page.keyboard.press('ArrowDown');
    const { top, bottom, list } = await page.evaluate(() => {
      const box = document.querySelector('.pointed > *').getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, list: document.querySelector('.files').getBoundingClientRect().top };
    });
    assert.ok(top > 0 && bottom <= list && list < 380, `${top} ${bottom} ${list}`);
  });

  test('scrolling under a resting pointer shows the file that came there', async (t) => {
    const { mock, page } = await shared.open(t);
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, repo.find(repo.head).subject);
    const { files } = repo.files(repo.head);
    const { x, y } = await rowPlace(page, 10);
    await page.mouse.move(x + 300, y);
    assert.ok((await pointedText(page)).startsWith(files[10].path));
    await page.mouse.wheel(0, 600);
    await page.waitForFunction((path) => document.querySelector('.pointed > :first-child').textContent.startsWith(path), files[110].path);
  });

  for (const [view, step] of [['bars', SLOT], ['names', 24]]) test(`the keyboard: one stop, arrows move and scroll: ${view}`, async (t) => {
    const { mock, page, problems } = await shared.open(t, { view, prepare: (server) => { server.failRefresh = true; } });
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, repo.find(repo.head).subject);
    const { files } = repo.files(repo.head);
    const list = page.locator('.files');
    const name = page.locator('.pointed > :first-child'); // with descriptions it is there, but hidden
    const check = async (index) => {
      assert.deepEqual(await pointedRows(page), [index]);
      assert.ok((await name.textContent()).startsWith(files[index].path), files[index].path);
      // A screen reader gets the same name, from the active option.
      const active = await list.evaluate((element) => {
        const option = document.getElementById(element.getAttribute('aria-activedescendant'));
        return { role: option.role, label: option.ariaLabel, inside: element.contains(option), list: element.role };
      });
      assert.ok(active.label.startsWith(`${files[index].path}, `));
      assert.deepEqual([active.role, active.inside, active.list], ['option', true, 'listbox']);
      const seen = await list.evaluate((element, [i, height]) => (
        i * height >= element.scrollTop && (i + 1) * height <= element.scrollTop + element.clientHeight), [index, step]);
      assert.ok(seen, `row ${index} is in sight`);
    };
    const leftAlone = async (message) => assert.deepEqual([await pointedRows(page), await name.textContent()], [[], ''], message);
    // The pointer rests over the list all the time and must not take over when the list scrolls.
    const { x, y } = await rowPlace(page, 20);
    await page.mouse.move(x + 200, y);
    await pointAtNothing(page);
    await page.mouse.move(x + 200, y);
    await check(20);
    assert.equal(await page.locator('.files, .files *').evaluateAll((all) => all.filter((element) => element.tabIndex >= 0).length), 1);
    await list.focus();
    await page.keyboard.press('ArrowDown');
    await check(21);
    await page.keyboard.press('End');
    await page.waitForTimeout(150);
    await check(files.length - 1);
    await page.keyboard.press('ArrowDown');
    await check(files.length - 1);
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(150);
    await check(files.length - 4);
    await page.keyboard.press('Home');
    await check(0);
    await page.keyboard.press('ArrowUp');
    await check(0);
    await page.keyboard.press('PageDown');
    const jumped = (await pointedRows(page))[0];
    assert.equal(jumped, Math.floor(await list.evaluate((element) => element.clientHeight) / step) - 1, 'a page less one row');
    await check(jumped);
    await page.keyboard.press('PageUp');
    await check(0);
    await page.mouse.move(x + 201, y);
    await check(20);
    // The wheel gives the word back to the pointer, and so does a click.
    await page.keyboard.press('ArrowDown');
    await check(21);
    await page.mouse.wheel(0, 10 * step);
    await page.waitForFunction((label) => document.getElementById('pointed')?.ariaLabel.startsWith(label), files[30].path);
    await page.keyboard.press('ArrowDown');
    await check(31);
    // While keys are used, the place of the focus is still seen when the pointer has left; after a click nothing is.
    await pointAtNothing(page);
    await check(31);
    await page.mouse.move(x + 200, y);
    await check(30);
    await page.mouse.down();
    await page.mouse.up();
    await check(30);
    await pointAtNothing(page);
    await leftAlone('the pointer has left');

    // Without a file pointed at, the first arrow takes the first one in sight.
    await list.evaluate((element, top) => { element.scrollTop = top; }, 200 * step);
    await page.keyboard.press('ArrowDown');
    await check(200);
    // Together with the focus, the file is left.
    await pickOption(page, 'liniowa');
    await leftAlone('the focus is somewhere else');
    await page.locator('.repos').getByText('garden').click();
    await waitForFiles(page, 'Hostile');
    await leftAlone('another list');
    assert.deepEqual(problems, []);
  });

  test('a touch leaves the name on the screen', async (t) => {
    const { mock, page: first } = await shared.open(t, { address: '#repo=garden' });
    const context = await first.context().browser().newContext({ hasTouch: true, viewport: { width: 900, height: 900 } });
    t.after(() => context.close());
    await context.request.post(`${mock.url}/api/login`, { data: { password: mock.password }, headers: { origin: mock.url } });
    const page = await context.newPage();
    await page.goto(`${mock.url}/#repo=garden`);
    await waitForFiles(page, 'Hostile');
    await page.locator('.refresh span').filter({ hasText: /^stan z/ }).waitFor();
    await waitForFiles(page, 'Hostile');
    const { repos } = mock;
    const { files } = repos.get('garden').files(repos.get('garden').head);
    const { x, y } = await rowPlace(page, files.findIndex(({ path }) => path === 'README.md'));
    await page.touchscreen.tap(x + 300, y);
    await page.waitForTimeout(100);
    assert.match(await pointedText(page), /^README\.md/);
    await page.locator('.files').focus();
    await page.keyboard.press('ArrowDown');
    assert.doesNotMatch(await pointedText(page), /README/);
    await page.touchscreen.tap(x + 300, y);
    assert.match(await pointedText(page), /^README\.md/, 'a touch after the keyboard');
  });

  test('descriptions are switched on and off in the header, and that is remembered', async (t) => {
    const { mock, page, problems } = await shared.open(t);
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, repo.find(repo.head).subject);
    const { files } = repo.files(repo.head);
    const picked = () => page.locator('.options [aria-pressed=true]').filter({ visible: true }).allInnerTexts();
    assert.deepEqual(await picked(), ['nie', 'foldery', 'log₂']);
    assert.match(await page.locator('.options').innerText(),
      /^opisy:\s+tak\s+\/\s+nie\s+kolejność:\s+foldery\s+\/\s+największe\s+\/\s+często zmieniane\s+skala:\s+log₂\s+\/\s+liniowa$/);
    const list = page.locator('.files');
    await list.evaluate((element) => { element.scrollTop = 6 * 500; });
    await pickView(page, 'names');
    assert.deepEqual(await picked(), ['tak', 'foldery', 'log₂']);
    assert.equal(await page.locator('.name').count(), files.length);
    assert.equal(await list.evaluate((element) => element.scrollTop), 24 * 500, 'the same files stay in sight');
    assert.equal(await page.locator('.pointed').isVisible(), false);
    await page.locator('.file').nth(502).hover();
    assert.deepEqual(await pointedRows(page), [502], 'a name is pointed at too');
    // For a screen reader both views are the same.
    assert.deepEqual(await list.evaluate((element) => [element.role, element.ariaMultiSelectable, element.ariaLabel, element.getAttribute('aria-activedescendant')]),
      ['listbox', 'true', 'pliki', 'pointed']);
    const remembered = () => page.evaluate(() => localStorage.getItem('git-visualisations.view'));
    assert.equal(await remembered(), 'names');
    await page.reload();
    await waitForFiles(page, /./);
    assert.deepEqual(await picked(), ['tak', 'foldery', 'log₂']);
    assert.equal(await page.locator('.name').count(), files.length);
    await pickView(page, 'bars');
    assert.equal(await remembered(), 'bars');
    // What was remembered when the switch still had the names of the views is understood, anything else is not.
    for (const [saved, expected] of [['names', 'tak'], ['bars', 'nie'], ['toString', 'nie'], ['tak', 'nie']]) {
      await page.evaluate((value) => localStorage.setItem('git-visualisations.view', value), saved);
      await page.reload();
      await waitForFiles(page, /./);
      assert.deepEqual(await picked(), [expected, 'foldery', 'log₂'], saved);
    }
    assert.deepEqual(problems, []);
  });

  test('the legend: a sample and a name for each colour', async (t) => {
    const { page } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    const legend = async () => Promise.all((await page.locator('.legend > *').all()).map(async (item) => (
      [await item.textContent(), await roleOf(item), await item.locator('.part').evaluate((sample) => getComputedStyle(sample).backgroundColor)])));
    const { ext1, ext2, ext3, ext4, ext5, muted } = COLOURS.dark;
    // A click picks the files of a type, so those that this version does not have are in the other colour.
    const expected = [['.txt', 'accent', ext1], ['.mjs', 'accent', ext2], ['.css', 'current', ext3], ['.html', 'accent', ext4],
      ['.json', 'current', ext5], ['pozostałe', 'accent', muted]].map(([name, role, colour]) => [name, role, rgb(colour)]);
    assert.deepEqual(await legend(), expected);
    await pickView(page, 'names');
    assert.deepEqual(await legend(), expected);
  });

  test('extensions keep their colours until the page is reloaded; files wait for them', async (t) => {
    const { mock, page } = await shared.open(t, { address: '#repo=garden' });
    const release = await hold(page, /\/extensions\?/);
    await page.reload();
    await versions(page).first().waitFor();
    await page.waitForTimeout(200); // the files have come, the ranking has not
    assert.equal(await page.locator('.file').count(), 0);
    mock.requests.length = 0;
    await release();
    await waitForFiles(page, 'Hostile');
    const asked = () => mock.requests.filter((request) => request.endsWith('/extensions')).length;
    const legend = () => page.locator('.legend > *').allInnerTexts();
    const first = ['.txt', '.mjs', '.css', '.html', '.json', 'pozostałe'];
    assert.deepEqual(await legend(), first);
    mock.extensions = ['mjs'];
    await versions(page).nth(2).click();
    await waitForFiles(page, 'Zmień');
    assert.deepEqual([await legend(), asked()], [first, 1]);
    // Another repository has its own ones; the first one keeps those that it had.
    await page.locator('.repos').getByText('landscape').click();
    await page.locator('.file').nth(100).waitFor();
    assert.deepEqual([await legend(), asked()], [['.mjs', 'pozostałe'], 2]);
    await page.locator('.repos').getByText('garden').click();
    await waitForFiles(page, 'Hostile');
    assert.deepEqual([await legend(), asked()], [first, 2]);
    await page.reload();
    await waitForFiles(page, 'Hostile');
    assert.deepEqual(await legend(), ['.mjs', 'pozostałe']);
  });

  test('without the ranking files are still shown, and it is asked for again', async (t) => {
    const { mock, page, problems } = await shared.open(t, {
      address: '#repo=garden', prepare: (server) => server.fail('/extensions', 500, 'internal'),
    });
    await waitForFiles(page, 'Hostile');
    assert.equal(await page.locator('.files .part:not(.muted)').count(), 0);
    assert.equal(await page.locator('.legend > *').count(), 0);
    mock.fail('/extensions');
    await versions(page).nth(2).click();
    await waitForFiles(page, 'Zmień');
    assert.ok(await page.locator('.files .part.ext1').count() > 0);
    assert.equal(colorOf('src/.env'), 'muted');
    assert.deepEqual(problems, []);
  });

  test('an answer that waited for the ranking does not replace a newer choice', async (t) => {
    const { page } = await shared.open(t, { address: '#repo=garden' });
    const release = await hold(page, /\/extensions\?/);
    await page.reload();
    await versions(page).first().waitFor();
    await page.waitForTimeout(200); // the files have come, the ranking has not
    await page.locator('.repos').getByText('meadow').click();
    await page.getByText('to repo nie ma jeszcze żadnej wersji').waitFor();
    await release();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.file').count(), 0);
  });
});
