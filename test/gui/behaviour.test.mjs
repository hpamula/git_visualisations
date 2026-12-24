import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSquares, COLOURS, hold, rgb, selectedShas, setUp, subjectOf, title, together, versions, waitForFiles } from './browser.mjs';

const shared = setUp();
const shasOf = (mock, id) => mock.repos.get(id).versions().versions.map((version) => version.sha);
const hash = (page) => page.evaluate(() => decodeURIComponent(location.hash));
const refreshed = (page) => page.locator('.refresh span').filter({ hasText: /^stan z/ }).waitFor();
const returnToTab = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const isRefresh = (request) => request.endsWith('/refresh');

// After Tab, a list with the focus has a frame as a whole, and the place in it is shown by the second square of a row: the
// row has no frame of its own, and its bar stays as it is.
async function checkPlaceOfFocus(page, view) {
  const { kind, index, frame, isPicked, isInSight, outlines, frames, bars } = await page.evaluate(() => {
    const element = document.activeElement;
    const list = element.closest('.files, .versions');
    const row = element === list ? document.getElementById('pointed') : element;
    const [box, view] = [row, list].map((one) => one.getBoundingClientRect());
    return {
      kind: list.classList[0],
      index: [...list.querySelectorAll('.file, .version')].indexOf(row),
      frame: box.height,
      isPicked: row.ariaSelected === 'true',
      isInSight: box.top >= view.top && box.bottom <= view.bottom,
      outlines: [element, list, row].map((one) => getComputedStyle(one).outlineStyle),
      frames: [...document.querySelectorAll('.marked')].map((one) => [one.contains(list), getComputedStyle(one, '::after')])
        .filter(([, { content }]) => content !== 'none').map(([isOwn, { border }]) => [isOwn, border]),
      bars: [...row.querySelectorAll('.part')].map((part) => getComputedStyle(part).backgroundColor),
    };
  });
  assert.deepEqual([isInSight, outlines, bars.includes(rgb(COLOURS.dark.fg))], [true, Array(3).fill('none'), false], kind);
  assert.deepEqual(frames, [[true, `2px solid ${rgb(COLOURS.dark.accent)}`]], `${kind}: a frame around this list only`);
  const height = view === 'bars' ? 5 : { files: 'a file with a name', versions: 'a version with a name' }[kind];
  await checkSquares(page, { [kind]: { rows: [index], height, picked: isPicked ? [index] : [], lit: [index], frame } }, 'the focus');
}

together('behaviour', () => {
  test('password: asked for in the page, wrong, right, too many attempts', async (t) => {
    const { mock, page, problems } = await shared.open(t, { logIn: false });
    const input = page.locator('main input[type=password]');
    await input.waitFor();
    assert.equal(await input.getAttribute('autocomplete'), 'current-password');
    await input.fill('nope');
    await page.getByText('wejdź').click();
    await page.getByText('złe hasło').waitFor();
    await input.fill(mock.password);
    await input.press('Enter');
    await waitForFiles(page, subjectOf(mock, 'landscape', mock.repos.get('landscape').head));
    assert.equal(await input.count(), 0);
    assert.ok(!page.url().includes(mock.password));

    // A session that ends later brings the form back and hides the data.
    mock.logOut();
    await versions(page).nth(3).click();
    await input.waitFor();
    assert.equal(await page.locator('.version, .file, .repos button').count(), 0);
    for (let i = 0; i < 5; i += 1) {
      const answer = page.waitForResponse('**/api/login');
      await input.fill(`wrong ${i}`);
      await input.press('Enter');
      await answer;
      await page.getByText('złe hasło').waitFor();
    }
    await input.press('Enter');
    await page.getByText('za dużo prób').waitFor();
    assert.deepEqual(problems, []);
  });

  test('a browser that does not keep the session is told so', async (t) => {
    const { mock, page } = await shared.open(t, { logIn: false });
    mock.fail('/api/repos', 401, 'unauthorized');
    await page.locator('main input').fill(mock.password);
    await page.locator('main input').press('Enter');
    await page.getByText('przeglądarka nie przyjęła ciasteczka').waitFor();
  });

  test('the newest version is the tip of the default branch, not the first of the list', async (t) => {
    const { mock, page } = await shared.open(t, {
      view: 'names',
      address: '#repo=garden',
      prepare: ({ repos }) => repos.get('garden').commit('Newer aside', { 'x.txt': 1 }, { branch: 'aside' }),
    });
    await waitForFiles(page, 'Hostile');
    assert.deepEqual(await selectedShas(page), [mock.repos.get('garden').head]);
    assert.equal(await hash(page), '#repo=garden');
    // Everything known about a version is on the screen.
    const details = page.locator('.version .details');
    assert.match(await details.nth(0).innerText(), /gałąź aside/);
    assert.match(await details.nth(1).innerText(), /[0-9a-f]{8}\s+\d\d\.\d\d\.\d{4} \d\d:\d\d\s+tag v2\.0\.0\s+tag v2\.0\.0-<i>rc<\/i>/);
    assert.match(await page.locator('header .facts').innerText(), /\d\d\.\d\d\.\d{4} \d\d:\d\d\s+<u>Mallory<\/u>\s+15 plików/);
  });

  test('sizes that arrive late are asked for again', async (t) => {
    const { mock, page } = await shared.open(t, { view: 'names', address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    await refreshed(page);
    const repo = mock.repos.get('garden');
    const late = repo.make('Late', {}, { unknown: ['late.bin'] });
    Object.assign(late, { changes: { 'late.bin': 5000 } });
    repo.commits.push(late);
    repo.head = late.sha;
    await page.clock.install();
    await page.getByText('odśwież', { exact: true }).click();
    await waitForFiles(page, 'Late');
    const row = page.locator('.file').filter({ hasText: 'late.bin' });
    await row.getByText('brak treści').waitFor();
    late.unknown = [];
    repo.find(shasOf(mock, 'garden')[1]).unknown = [];
    await page.clock.runFor(11_000);
    await row.locator('.part').waitFor();
    assert.equal(await row.getByText('brak treści').count(), 0);
  });

  test('a comparison that failed is asked for again even without the remote', async (t) => {
    const { mock, page } = await shared.open(t, { address: '#repo=garden', prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, 'Hostile');
    const [,, older] = shasOf(mock, 'garden');
    mock.fail(`/files/${older}`, 500, 'internal'); // one of the two is enough
    await versions(page).nth(2).locator('.check').click();
    await title(page).getByText('błąd serwera').waitFor();
    mock.fail(`/files/${older}`);
    await page.getByText('odśwież', { exact: true }).click();
    await waitForFiles(page, '→');
  });

  test('versions that disappear and come back', async (t) => {
    const { mock, page } = await shared.open(t, { view: 'names', address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    await refreshed(page);
    const repo = mock.repos.get('garden');
    repo.commits.at(-1).unknown = [];
    const refresh = () => page.getByText('odśwież', { exact: true }).click();
    await refresh();
    await page.locator('.unknown').waitFor({ state: 'detached' });
    const { commits, head } = repo;
    Object.assign(repo, { commits: [], head: null });
    await refresh();
    await page.getByText('to repo nie ma jeszcze żadnej wersji').waitFor();
    Object.assign(repo, { commits, head });
    await refresh();
    await waitForFiles(page, 'Hostile');
    assert.equal(await page.locator('.file').count(), 15);
  });

  for (const view of ['bars', 'names']) test(`focus is visible on everything reached with Tab: ${view}`, async (t) => {
    const { page } = await shared.open(t, { view, address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    await page.getByText('kolory', { exact: true }).click();
    await page.locator('.swatch').first().click();
    await page.locator('.file').first().click();
    await page.locator('.repos button').first().focus();
    const seen = new Set();
    for (let i = 0; i < 100; i += 1) {
      await page.keyboard.press('Tab');
      const { kind, outline } = await page.evaluate(() => {
        const element = document.activeElement;
        return { kind: `${element.tagName} ${element.type ?? ''} ${element.className}`, outline: getComputedStyle(element).outline };
      });
      if (kind.startsWith('BODY')) break;
      seen.add(kind.trim().replace(/ (aimed|touched)/g, ''));
      if (/^DIV {2}(version|files)/.test(kind)) await checkPlaceOfFocus(page, view);
      else assert.match(outline, /rgb\(77, 163, 255\) solid 2px/, kind);
    }
    for (const kind of ['BUTTON button', 'DIV  version', 'BUTTON button swatch', 'INPUT text mono', 'INPUT range', `DIV  files ${view}`, 'TEXTAREA textarea mono']) {
      assert.ok(seen.has(kind), `${kind} is reachable: ${[...seen]}`);
    }
  });

  test('starts with the first repository and its newest version', async (t) => {
    const { mock, page } = await shared.open(t);
    const { head } = mock.repos.get('landscape');
    await waitForFiles(page, subjectOf(mock, 'landscape', head));
    assert.deepEqual(await selectedShas(page), [head]);
    assert.equal(await hash(page), '#repo=landscape', 'the newest version is not in the address');
    assert.deepEqual(await page.locator('.repos button').allInnerTexts(), ['landscape', '1', '2', 'garden', '1', '2', 'meadow', '1', '2']);
    assert.equal(await versions(page).count(), 2000);
  });

  test('picking with the mouse', async (t) => {
    const { mock, page } = await shared.open(t);
    const shas = shasOf(mock, 'landscape');
    await waitForFiles(page, subjectOf(mock, 'landscape', shas[0]));
    const pickedNow = async (...indexes) => assert.deepEqual(await selectedShas(page), indexes.map((index) => shas[index]));

    await versions(page).nth(2).click();
    await pickedNow(2);
    await versions(page).nth(4).locator('.check').click();
    await pickedNow(2, 4);
    for (const [index, ...expected] of [[1, 1, 4], [6, 1, 6]]) {
      await versions(page).nth(index).click({ modifiers: ['Shift'] });
      await pickedNow(...expected);
    }
    await waitForFiles(page, '→');
    // With Ctrl a click takes files away, versions stay as they are.
    for (const index of [6, 9]) {
      await versions(page).nth(index).click({ modifiers: ['Control'] });
      await pickedNow(1, 6);
    }
    assert.match(await title(page).innerText(), new RegExp(`${shas[6].slice(0, 8)}[^]*→[^]*${shas[1].slice(0, 8)}`));
    assert.equal(await hash(page), `#repo=landscape&v=${shas[1]},${shas[6]}`);

    await versions(page).nth(6).locator('.check').click();
    await pickedNow(1);
    await versions(page).nth(1).locator('.check').click();
    await pickedNow(1);
    assert.equal(await page.evaluate(() => String(getSelection())), '');

    await page.goBack();
    await pickedNow(1, 6);
    await page.reload();
    await waitForFiles(page, '→');
    await pickedNow(1, 6);
  });

  for (const view of ['bars', 'names']) test(`picking with the keyboard: ${view}`, async (t) => {
    const { mock, page } = await shared.open(t, { view });
    const shas = shasOf(mock, 'landscape');
    await waitForFiles(page, subjectOf(mock, 'landscape', shas[0]));
    await page.getByText('odśwież', { exact: true }).focus();
    await page.keyboard.press('Tab');
    const focused = () => page.evaluate(() => document.activeElement.dataset.sha);
    assert.equal(await focused(), shas[0], 'one row takes part in moving with Tab');
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp']) await page.keyboard.press(key);
    assert.equal(await focused(), shas[2]);
    assert.deepEqual(await selectedShas(page), [shas[0]], 'moving does not pick');
    await checkPlaceOfFocus(page, view);

    await page.keyboard.press('Space');
    assert.deepEqual(await selectedShas(page), [shas[0], shas[2]]);
    await page.keyboard.press('Enter');
    assert.deepEqual(await selectedShas(page), [shas[2]]);
    await page.keyboard.press('End');
    assert.equal(await focused(), shas.at(-1));
    await page.keyboard.press('Home');
    assert.equal(await focused(), shas[0]);
  });

  test('a late answer does not replace a newer choice', async (t) => {
    const { mock, page, problems } = await shared.open(t);
    const shas = shasOf(mock, 'landscape');
    await waitForFiles(page, subjectOf(mock, 'landscape', shas[0]));
    const releaseFiles = await hold(page, `**/files/${shas[5]}`);
    await versions(page).nth(5).click();
    await versions(page).nth(8).click();
    await title(page).filter({ hasText: subjectOf(mock, 'landscape', shas[8]) }).waitFor();
    await releaseFiles();
    await page.waitForTimeout(300);
    await waitForFiles(page, subjectOf(mock, 'landscape', shas[8]));
    assert.match(await page.locator('header .facts').innerText(), new RegExp(shas[8].slice(0, 8)));

    // The same for a slow repository.
    const releaseVersions = await hold(page, '**/garden/versions');
    await page.getByText('garden', { exact: true }).click();
    await page.getByText('wczytuję…').waitFor();
    await page.getByText('meadow', { exact: true }).click();
    await page.getByText('to repo nie ma jeszcze żadnej wersji').waitFor();
    await releaseVersions();
    await page.waitForTimeout(300);
    assert.equal(await versions(page).count(), 0);
    assert.equal(await hash(page), '#repo=meadow');
    assert.deepEqual(problems, []);
  });

  test('refreshing in the background moves to the new newest version', async (t) => {
    const { mock, page } = await shared.open(t, {
      prepare: (server) => {
        server.repos.get('landscape').commitUpstream('Fresh from upstream', { 'fresh.txt': 10 });
        server.delay('/refresh', 200);
      },
    });
    await waitForFiles(page, 'Fresh from upstream');
    await refreshed(page);
    assert.equal(await versions(page).count(), 2001);
    assert.equal(await hash(page), '#repo=landscape');
    assert.equal(mock.requests.filter(isRefresh).length, 1);
    assert.equal(await versions(page).first().getAttribute('aria-selected'), 'true');
  });

  // The version is far enough to scroll to it: 60 names are as good as 600 bars.
  for (const [view, index] of [['bars', 600], ['names', 60]]) test(`refreshing keeps the choice and the place in the list: ${view}`, async (t) => {
    const { mock, page } = await shared.open(t, { view });
    const repo = mock.repos.get('landscape');
    await waitForFiles(page, subjectOf(mock, 'landscape', repo.head));
    await refreshed(page);
    const chosen = shasOf(mock, 'landscape')[index];
    const row = page.locator(`[data-sha="${chosen}"]`);
    await row.click();
    assert.ok(await page.locator('.versions').evaluate((list) => list.scrollTop) > 1000);
    await page.locator('.files').evaluate((list) => { list.scrollTop = 3000; });
    const place = () => row.evaluate((element) => element.getBoundingClientRect().top);
    const before = await place();

    repo.commitUpstream('One more', { 'one.txt': 1 });
    repo.commitUpstream('And another', { 'two.txt': 2 });
    await page.getByText('odśwież', { exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.version').length === 2002);
    assert.equal(await place(), before);
    assert.deepEqual(await selectedShas(page), [chosen]);
    const scrolled = () => page.locator('.files').evaluate((list) => list.scrollTop);
    assert.equal(await scrolled(), 3000);
    await versions(page).nth(2).locator('.check').evaluate((check) => check.click());
    await waitForFiles(page, '→');
    assert.equal(await scrolled(), 0, 'a comparison is another list, shown from its top');
  });

  test('returning to the tab refreshes at most every 30 seconds', async (t) => {
    const start = Date.now();
    const { mock, page } = await shared.open(t);
    await waitForFiles(page, /./);
    await refreshed(page);
    const count = () => mock.requests.filter(isRefresh).length;
    await returnToTab(page);
    await page.waitForTimeout(200);
    assert.equal(count(), 1);
    await page.clock.setFixedTime(start + 29_900);
    await returnToTab(page);
    await page.waitForTimeout(200);
    assert.equal(count(), 1);
    await page.clock.setFixedTime(Date.now() + 31_000);
    const again = page.waitForRequest('**/refresh');
    await returnToTab(page);
    await again;
    await returnToTab(page);
    await page.waitForTimeout(200);
    assert.equal(count(), 2);
  });

  test('a failed refresh is a caption, and the data stay', async (t) => {
    const { mock, page, problems } = await shared.open(t, { prepare: (server) => { server.failRefresh = true; } });
    await waitForFiles(page, /./);
    await page.getByText('nie udało się odświeżyć').waitFor();
    assert.ok(await page.locator('.file').count() > 3000);
    mock.failRefresh = false;
    await page.getByText('odśwież', { exact: true }).click();
    await refreshed(page);
    assert.deepEqual(problems, []);
  });

  test('errors are shown in the header and go away', async (t) => {
    const { mock, page, problems } = await shared.open(t);
    const shas = shasOf(mock, 'landscape');
    await waitForFiles(page, subjectOf(mock, 'landscape', shas[0]));
    mock.fail('/files/', 500, 'internal');
    await versions(page).nth(2).click();
    await title(page).getByText('błąd serwera').waitFor();
    assert.equal(await page.locator('.file').count(), 0);
    mock.fail('/files/');
    await versions(page).nth(2).click();
    await waitForFiles(page, subjectOf(mock, 'landscape', shas[2]));

    await page.route('**/files/**', (route) => route.abort());
    await versions(page).nth(3).click();
    await title(page).getByText('brak połączenia z serwerem').waitFor();
    assert.deepEqual(problems, []);
  });

  test('an address with a missing version, and changing the address by hand', async (t) => {
    const { mock, page } = await shared.open(t, { address: `#repo=garden&v=${'0'.repeat(40)}` });
    const shas = shasOf(mock, 'garden');
    await page.getByText('wybranej wersji już nie ma').waitFor();
    assert.deepEqual(await selectedShas(page), [shas[0]]);
    await page.evaluate((sha) => { location.hash = `#repo=garden&v=latest,${sha}`; }, shas[3]);
    await waitForFiles(page, '→');
    assert.deepEqual(await selectedShas(page), [shas[0], shas[3]]);
    await page.evaluate(() => { location.hash = '#repo=landscape'; });
    await waitForFiles(page, subjectOf(mock, 'landscape', mock.repos.get('landscape').head));
  });

  test('the remark about a missing version comes and goes with the choice', async (t) => {
    const { page } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    await refreshed(page);
    const remark = title(page).getByText('wybranej wersji już nie ma');
    await page.evaluate(() => { location.hash = `#repo=garden&v=${'0'.repeat(40)}`; });
    await remark.waitFor();
    await versions(page).first().click();
    await remark.waitFor({ state: 'hidden' });
  });

  test('a repository that failed to load can be opened again', async (t) => {
    const { mock, page, problems } = await shared.open(t);
    const repo = (name) => page.locator('.repos').getByText(name);
    await waitForFiles(page, /./);
    mock.fail('garden/versions', 500, 'internal');
    mock.failRefresh = true;
    await repo('garden').click();
    await title(page).getByText('błąd serwera').waitFor();
    assert.equal(await hash(page), '#repo=garden');
    mock.fail('garden/versions');
    await page.getByText('odśwież', { exact: true }).click(); // fails, but the local data are there
    await waitForFiles(page, 'Hostile');

    mock.fail('landscape/versions', 500, 'internal');
    await repo('landscape').click();
    await title(page).getByText('błąd serwera').waitFor();
    mock.fail('landscape/versions');
    await repo('landscape').click();
    await waitForFiles(page, subjectOf(mock, 'landscape', mock.repos.get('landscape').head));
    assert.deepEqual(problems, []);
  });

  test('a refresh that ends while a repository is opening does not disturb it', async (t) => {
    const { mock, page } = await shared.open(t, {
      address: '#repo=garden', prepare: (server) => server.delay('garden/refresh', 700),
    });
    await waitForFiles(page, 'Hostile');
    await page.locator('.repos').getByText('meadow').click();
    await page.getByText('to repo nie ma jeszcze żadnej wersji').waitFor();
    mock.delay('garden/versions', 900);
    await page.locator('.repos').getByText('garden').click();
    await waitForFiles(page, 'Hostile');
    await page.goBack();
    await page.getByText('to repo nie ma jeszcze żadnej wersji').waitFor();
    assert.equal(await hash(page), '#repo=meadow');
  });

  test('a session that ended: the clicked repository opens after logging in and is refreshed', async (t) => {
    const { mock, page, problems } = await shared.open(t);
    await waitForFiles(page, /./);
    await refreshed(page);
    const logIn = async () => {
      await page.locator('main input').fill(mock.password);
      await page.locator('main input').press('Enter');
    };
    mock.logOut();
    await page.locator('.repos').getByText('garden').click();
    await logIn();
    await waitForFiles(page, 'Hostile');
    await refreshed(page);

    mock.repos.get('garden').commitUpstream('Upstream news', { 'news.txt': 5 });
    mock.logOut();
    await page.getByText('odśwież', { exact: true }).click();
    await logIn();
    await waitForFiles(page, 'Upstream news');
    await refreshed(page);

    // A slow refresh from before the login still ends its caption after it.
    mock.delay('/refresh', 1000);
    await page.getByText('odśwież', { exact: true }).click();
    await page.waitForTimeout(100);
    mock.logOut();
    await versions(page).nth(2).click();
    await logIn();
    await page.getByText('odświeżam…').waitFor();
    await refreshed(page);
    assert.deepEqual(problems, []);
  });

  test('a background refresh does not take the focus from the switches', async (t) => {
    const { mock, page } = await shared.open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    await refreshed(page);
    await versions(page).nth(2).locator('.check').click();
    await waitForFiles(page, '→');
    await page.getByText('wszystkie', { exact: true }).click();
    // Some sizes are missing in the newer version, so its files are asked for again after a refresh.
    const asked = mock.requests.length;
    const again = page.waitForResponse('**/files/**');
    await page.getByText('odśwież', { exact: true }).evaluate((button) => button.click());
    await again;
    await page.waitForTimeout(200);
    await waitForFiles(page, '→');
    assert.deepEqual(mock.requests.slice(asked).filter((request) => request.includes('/files/')), [`GET /api/repos/garden/files/${shasOf(mock, 'garden')[0]}`]);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'wszystkie');
  });

  test('comparing versions with the same files', async (t) => {
    const { page } = await shared.open(t, {
      address: '#repo=garden', prepare: (server) => server.repos.get('garden').commit('Nothing', {}),
    });
    await waitForFiles(page, 'Nothing');
    await versions(page).nth(1).locator('.check').click();
    await page.getByText('te wersje mają takie same pliki').waitFor();
    await page.getByText('wszystkie', { exact: true }).click();
    assert.ok(await page.locator('.file').count() > 0);
  });

  test('nothing pops up: no titles, selects, dialogs or colour inputs', async (t) => {
    const { page } = await shared.open(t);
    await waitForFiles(page, /./);
    await page.getByText('kolory', { exact: true }).click();
    await page.locator('.swatch').first().click();
    await page.locator('.file').first().click();
    await page.locator('.selection').getByText('kopiuj', { exact: true }).click();
    const check = async () => {
      assert.equal(await page.locator('body [title], select, dialog, [popover], input[type=color], body [style*=url]').count(), 0);
      const positioned = await page.evaluate(() => [...document.querySelectorAll('body *')]
        .filter((element) => getComputedStyle(element).position === 'fixed' || getComputedStyle(element).animationName !== 'none').length);
      assert.equal(positioned, 0);
    };
    await check();
    await page.getByText('skróty', { exact: true }).click();
    await versions(page).nth(3).hover();
    await check();
  });
});
