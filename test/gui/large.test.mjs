// Thousands of rows: only what changes is touched, and nothing is drawn or asked for in vain.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRandom } from '../support/mock-server.mjs';
import { eventually, nextFrame, pointAtNothing, rowPlace, setUp, together, versions, waitForFiles } from './browser.mjs';

const shared = setUp();

const subjects = (page) => page.locator('.version .subject').allTextContents();
const groupSizes = (page) => page.locator('.versions').evaluate((list) => [...list.children].map((group) => group.children.length));

// Counts what changes in a list until the returned function is called: { rows: with other attributes, lists: with other
// children }.
async function watch(page, name) {
  await page.evaluate((selector) => {
    window.changes = [];
    window.watcher = new MutationObserver((list) => window.changes.push(...list));
    window.watcher.observe(document.querySelector(selector), { subtree: true, childList: true, attributes: true });
  }, name);
  return () => page.evaluate(() => {
    const all = [...window.changes, ...window.watcher.takeRecords()];
    window.watcher.disconnect();
    const count = (type, elements) => new Set(all.filter((change) => change.type === type && change.target.matches(elements)).map(({ target }) => target)).size;
    return { rows: count('attributes', '.file, .file *'), lists: count('childList', '*') };
  });
}

together('groups of versions', () => {
  test('are full from the oldest one, and arrows go from one to the next', async (t) => {
    const { mock, page, problems } = await shared.open(t);
    await waitForFiles(page, /./);
    const all = mock.repos.get('landscape').versions().versions;
    assert.deepEqual(await subjects(page), all.map(({ subject }) => subject));
    assert.deepEqual(await groupSizes(page), Array(20).fill(100));
    const focused = () => page.evaluate(() => document.activeElement.dataset.sha);
    await versions(page).nth(99).focus();
    for (const [key, index] of [['ArrowDown', 100], ['ArrowUp', 99], ['End', 1999], ['ArrowDown', 1999], ['Home', 0], ['ArrowUp', 0]]) {
      await page.keyboard.press(key);
      assert.equal(await focused(), all[index].sha, key);
    }
    assert.deepEqual(problems, []);
  });

  test('stay in order when versions come and go anywhere', async (t) => {
    const { mock, page, problems } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    const refreshed = page.getByText('odświeżam…');
    await refreshed.waitFor({ state: 'hidden' });
    const random = createRandom(5);
    let shown = [];
    let count = 0;
    const make = () => {
      count += 1;
      return { sha: count.toString(16).padStart(40, '0'), subject: `Change ${count}`, time: 1_700_000_000, author: 'Ada Example', tags: [], branches: [], branch: null };
    };
    await page.route('**/garden/versions', (route) => route.fulfill({ json: { defaultSha: shown[0].sha, defaultBranch: 'main', refreshedAt: null, versions: shown } }));
    await page.route('**/garden/files/*', (route) => route.fulfill({ json: { files: [] } }));
    for (const [added, removed] of [[250, 0], [1, 0], [49, 0], [1, 0], [120, 30], [0, 200], [3, 3], [0, 185], [400, 0], [0, 100]]) {
      const isOnTop = random() < 0.5;
      for (let i = 0; i < removed; i += 1) shown.splice(Math.floor(random() * shown.length), 1);
      for (let i = 0; i < added; i += 1) shown.splice(isOnTop ? 0 : Math.floor(random() * shown.length), 0, make());
      await page.getByText('odśwież', { exact: true }).click();
      await eventually(() => subjects(page), shown.map(({ subject }) => subject), `+${added} −${removed}`);
      const sizes = await groupSizes(page);
      assert.deepEqual(sizes.slice(1), Array(Math.ceil(shown.length / 100) - 1).fill(100));
      assert.ok(sizes[0] > 0 && sizes[0] <= 100);
      await refreshed.waitFor({ state: 'hidden' });
    }
    assert.deepEqual(problems, []);
  });

  test('those out of sight take the same place as when they are seen', async (t) => {
    const { page } = await shared.open(t);
    await waitForFiles(page, /./);
    const height = () => page.locator('.versions').evaluate((list) => list.scrollHeight);
    for (const [key, row] of [['0', 6], ['+', 7], ['0', 6]]) {
      await page.keyboard.press(key);
      assert.equal(await height(), 2000 * row);
      for (const place of [0.5, 1]) {
        await page.locator('.versions').evaluate((list, share) => { list.scrollTop = share * list.scrollHeight; }, place);
        await nextFrame(page);
        assert.equal(await height(), 2000 * row);
      }
    }
  });
});

together('only what changes is touched', () => {
  test('pointing at files and versions, and picking a file', async (t) => {
    const { mock, page, problems } = await shared.open(t);
    await waitForFiles(page, /./);
    await page.waitForResponse('**/history', { timeout: 1000 }).catch(() => {}); // it may have come before
    const related = (kind) => page.locator(`.${kind} .related`).count();
    const history = mock.repos.get('landscape').history();
    const shas = mock.repos.get('landscape').versions().versions.map(({ sha }) => sha);
    const { left, top } = await page.locator('.versions').evaluate((list) => list.getBoundingClientRect().toJSON());

    await page.mouse.move(left + 100, top + 3);
    let wanted = 0;
    for (const index of [1, 2, 3, 4, 5]) {
      const before = wanted;
      const { added, changed, removed } = history.commits.find(({ sha }) => sha === shas[index]);
      wanted = added.length + changed.length + removed.length;
      const stop = await watch(page, '.files');
      await page.mouse.move(left + 100, top + 6 * index + 3);
      await nextFrame(page);
      const { rows, lists } = await stop();
      if (index > 1) assert.ok(rows <= before + wanted, `${rows} files for ${before} and ${wanted} changes`);
      assert.equal(lists, 0);
      assert.ok(await related('files') <= wanted);
    }

    // With keys, the other list goes from one state to the next, with nothing in between.
    await versions(page).nth(3).focus();
    const names = page.locator('.pointed > :first-child');
    await page.evaluate(() => {
      window.names = [];
      new MutationObserver(() => window.names.push(document.querySelector('.pointed > :first-child').textContent))
        .observe(document.querySelector('.pointed > :first-child'), { childList: true });
    });
    await page.keyboard.press('ArrowDown');
    assert.ok((await names.textContent()).includes(shas[4].slice(0, 8)));
    assert.equal(await page.evaluate(() => window.names.length), 1);

    const { x, y } = await rowPlace(page, 10);
    await page.mouse.move(x + 200, y);
    const stop = await watch(page, '.files');
    await page.mouse.down();
    await page.mouse.up();
    assert.equal(await page.locator('.file.picked').count(), 1);
    await nextFrame(page);
    assert.deepEqual(await stop(), { rows: 1, lists: 0 }, 'lengths of bars do not depend on the height of the list');
    assert.deepEqual(problems, []);
  });
});

together('nothing is asked for or drawn in vain', () => {
  const asked = (mock, from) => mock.requests.slice(from).filter((request) => request.includes('/files/'));

  test('another version of one member of a comparison brings only its own files', async (t) => {
    const { mock, page, problems } = await shared.open(t, {
      address: '#repo=landscape&g1=landscape&g2=meadow',
      prepare: (server) => { server.repos.get('meadow').commit('Mow', { 'a.txt': 5 }); server.repos.get('meadow').commit('Rake', { 'a.txt': 6, 'b.txt': 7 }); },
    });
    await waitForFiles(page, 'porównanie grup repo');
    const [head, before] = mock.repos.get('landscape').versions().versions.map(({ sha }) => sha);
    for (const [index, sha] of [[1, before], [0, head]]) {
      const from = mock.requests.length;
      await versions(page).nth(index).click();
      await eventually(() => asked(mock, from), [`GET /api/repos/landscape/files/${sha}`]);
      await waitForFiles(page, 'porównanie grup repo');
    }
    assert.deepEqual(problems, []);
  });

  test('missing sizes are asked for again without a word, and only new ones are drawn', async (t) => {
    const { mock, page, problems } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    await page.getByText('odświeżam…').waitFor({ state: 'hidden' });
    const refresh = async () => {
      const from = mock.requests.length;
      await page.evaluate(() => {
        window.words = [];
        new MutationObserver(() => window.words.push(document.querySelector('.status').textContent))
          .observe(document.querySelector('.status'), { childList: true, characterData: true, subtree: true });
      });
      const stop = await watch(page, '.files');
      const answer = page.waitForResponse('**/files/*');
      await page.getByText('odśwież', { exact: true }).click();
      await answer;
      await nextFrame(page);
      assert.equal(asked(mock, from).length, 1);
      assert.deepEqual(await page.evaluate(() => window.words.filter(Boolean)), []);
      return (await stop()).lists;
    };
    const unknown = page.locator('.file[aria-label^="not-downloaded.bin, brak treści"]');
    assert.equal(await unknown.count(), 1);
    assert.equal(await refresh(), 0, 'the same answer');
    assert.equal(await unknown.count(), 1);
    mock.repos.get('garden').commits.at(-1).unknown.length = 0;
    assert.ok(await refresh() > 0, 'a size has come');
    await unknown.waitFor({ state: 'detached' });
    assert.deepEqual(problems, []);
  });

  test('a click on the option that is already chosen leaves the list alone', async (t) => {
    const { page } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    await page.getByText('odświeżam…').waitFor({ state: 'hidden' });
    const stop = await watch(page, '.files');
    for (const option of await page.locator('.options button[aria-pressed=true]').all()) if (await option.isVisible()) await option.click();
    assert.deepEqual(await stop(), { rows: 0, lists: 0 });
  });
});

together('the place of the focus', () => {
  const lit = (page) => page.evaluate(() => ['#pointed', '.aimed'].map((name) => {
    const row = document.querySelector(name);
    return row && [...row.closest('.files, .versions').querySelectorAll('.file, .version')].indexOf(row);
  }));

  test('is seen again when the pointer has left, if keys are used', async (t) => {
    const { page, problems } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    const { x, y } = await rowPlace(page, 6);
    const version = await versions(page).nth(1).boundingBox();
    const overFile = () => page.mouse.move(x + 200, y);
    const overVersion = () => page.mouse.move(version.x + 100, version.y + 2);

    // In the list of versions the focus stays where it was.
    await versions(page).nth(2).focus();
    await page.keyboard.press('ArrowDown');
    for (const over of [overVersion, overFile]) {
      await over();
      await pointAtNothing(page);
      assert.deepEqual(await lit(page), [null, 3]);
    }
    // In the list of files the pointer takes it along, for the next arrow goes from there.
    await page.locator('.files').focus();
    await page.keyboard.press('ArrowDown');
    await overFile();
    await pointAtNothing(page);
    assert.deepEqual(await lit(page), [6, null]);
    await page.keyboard.press('ArrowDown');
    assert.deepEqual(await lit(page), [7, null]);
    await overVersion();
    assert.deepEqual(await lit(page), [7, 1]);
    await pointAtNothing(page);
    assert.deepEqual(await lit(page), [7, null]);
    await page.keyboard.press('Shift+Tab');
    assert.deepEqual(await lit(page), [null, null], 'another place has the focus');
    assert.deepEqual(problems, []);
  });

  test('is not shown after a click, also when keys follow that are not for the list', async (t) => {
    const { page } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    const { x, y } = await rowPlace(page, 6);
    await page.mouse.click(x + 200, y);
    for (const key of ['Escape', '+', '0']) await page.keyboard.press(key);
    await page.mouse.move(x + 200, y + 1);
    await pointAtNothing(page);
    assert.deepEqual(await lit(page), [null, null]);
    await versions(page).nth(0).click({ position: { x: 200, y: 2 } });
    await page.keyboard.press('Escape');
    await pointAtNothing(page);
    assert.deepEqual(await lit(page), [null, null]);
  });

  test('has a whole frame around every button of the header', async (t) => {
    const { page } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    const cut = await page.locator('.about').evaluate((about) => {
      const { left, right, top, bottom } = about.getBoundingClientRect();
      return [...about.querySelectorAll('button')].filter((button) => button.checkVisibility()).filter((button) => {
        const box = button.getBoundingClientRect();
        return box.left - 2 < left || box.right + 2 > right || box.top - 2 < top || box.bottom + 2 > bottom;
      }).map((button) => button.textContent);
    });
    assert.deepEqual(cut, []);
  });
});
