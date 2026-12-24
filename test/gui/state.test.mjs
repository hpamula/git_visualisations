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
  checkMarks, eventually, hold, litRows, nextFrame, pickedLines, pickOption, pointAtNothing, roleOf, rowPlace, selectedShas, setUp, title, together,
  touchedVersions, versions, waitForFiles,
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

// To be sure that something does not come: long enough for answers that are not held back.
const wait = (page) => page.waitForTimeout(300);

together('groups and their versions', () => {
  test('a list of versions that cannot be read leaves the comparison alone', async (t) => {
    const { mock, page, problems } = await open(t);
    await waitForFiles(page, GROUPS);
    mock.fail('/north/versions', 500, 'internal');
    mock.failRefresh = false;
    await repoButton(page, 'north').click();
    await wait(page);
    assert.equal((await paths(page)).length, 4);
    await refreshButton(page).click();
    await eventually(() => refreshStatus(page).then((text) => text.startsWith('nie udało się odświeżyć: north')), true);
    assert.equal((await paths(page)).length, 4);
    mock.fail('/north/versions');
    await refreshButton(page).click();
    await eventually(() => refreshStatus(page).then((text) => text.startsWith('stan z ')), true);
    assert.equal(await versions(page).count(), 3);
    assert.deepEqual(await paths(page), ['app.mjs', 'only-north.txt', 'only-south.txt', 'README.md']);
    assert.deepEqual(problems, []);
  });

  test('a refresh that ends when its repository is not on the screen still counts', async (t) => {
    const { mock, page, problems } = await open(t, { address: '#repo=south', canRefresh: true });
    await waitForFiles(page, 'south');
    mock.repos.get('north').commitUpstream('north has news', { 'fresh.txt': 10 });
    const release = await hold(page, '**/north/refresh');
    await repoButton(page, 'north').click();
    await waitForFiles(page, 'north');
    await repoButton(page, 'south').click();
    await waitForFiles(page, 'south');
    const answer = page.waitForResponse('**/north/refresh');
    await release();
    await answer;
    await groupButton(page, 'north', 1).click();
    await groupButton(page, 'south', 2).click();
    await waitForFiles(page, GROUPS);
    assert.ok((await paths(page)).includes('fresh.txt'));
    assert.deepEqual(problems, []);
  });

  test('a repository takes part with the version that is chosen in the list', async (t) => {
    const { mock, page, problems } = await open(t, { address: '#repo=south' });
    const [newest, middle, oldest] = shasOf(mock, 'south');
    await waitForFiles(page, 'south');
    await versions(page).nth(2).click();
    await waitForFiles(page, 'south begins');
    await groupButton(page, 'south', 2).click();
    await groupButton(page, 'north', 1).click();
    await waitForFiles(page, GROUPS);
    assert.deepEqual(await selectedShas(page), [oldest]);
    assert.match(await hash(page), new RegExp(`&g1=north&g2=south@${oldest}$`));

    // The same when another one is chosen while there is nothing to compare with.
    await groupButton(page, 'north', 1).click();
    await waitForFiles(page, 'south begins');
    await versions(page).nth(1).click();
    await waitForFiles(page, 'south changes the app');
    await groupButton(page, 'north', 1).click();
    await waitForFiles(page, GROUPS);
    assert.deepEqual(await selectedShas(page), [middle]);
    assert.match(await hash(page), new RegExp(`&g2=south@${middle}$`));

    // Of two versions none is the one.
    await repoButton(page, 'garden').click();
    await waitForFiles(page, 'Hostile');
    await repoButton(page, 'south').click();
    await waitForFiles(page, 'south');
    await versions(page).nth(2).locator('.check').click();
    await waitForFiles(page, '→');
    await groupButton(page, 'south', 2).click();
    await groupButton(page, 'north', 1).click();
    await waitForFiles(page, GROUPS);
    assert.deepEqual(await selectedShas(page), [newest]);
    assert.deepEqual(problems, []);
  });

  test('a version of a member that is gone: a remark with its name, and an address without it', async (t) => {
    const { page, problems } = await open(t, { address: `#repo=south&g1=north@${'a'.repeat(40)}&g2=south` });
    await title(page).getByText('north: wybranej wersji już nie ma').waitFor();
    assert.equal(await hash(page), '#repo=south&g1=north&g2=south');
    assert.equal((await paths(page)).length, 4);
    await groupButton(page, 'east', 2).click();
    await waitForFiles(page, GROUPS); // the remark is about the previous choice
    assert.deepEqual(problems, []);
  });

  test('the newest version is followed also when the address names its sha', async (t) => {
    let sha;
    const { mock, page, problems } = await open(t, {
      address: '#repo=garden', canRefresh: true, prepare: (server) => { sha = server.repos.get('south').head; },
    });
    await waitForFiles(page, 'Hostile');
    await page.evaluate((text) => { location.hash = text; }, `#repo=south&g1=north&g2=south@${sha}`);
    await waitForFiles(page, GROUPS);
    assert.equal(await hash(page), '#repo=south&g1=north&g2=south');
    mock.repos.get('south').commitUpstream('south has news', { 'fresh.txt': 10 });
    await refreshButton(page).click();
    await eventually(async () => (await paths(page)).includes('fresh.txt'), true);
    assert.deepEqual(await selectedShas(page), [mock.repos.get('south').head]);
    assert.deepEqual(problems, []);
  });

  test('the legend tells which version it is, unless it is the newest one', async (t) => {
    const { mock, page, problems } = await open(t);
    await waitForFiles(page, GROUPS);
    const legend = () => page.locator('.legend > span').allTextContents();
    assert.deepEqual(await legend(), ['1: north', '2: south', 'identyczne']);
    await versions(page).nth(2).click();
    await waitForFiles(page, GROUPS);
    const south = `2: south ${shasOf(mock, 'south')[2].slice(0, 8)}`;
    assert.deepEqual(await legend(), ['1: north', south, 'identyczne']);
    await repoButton(page, 'north').click();
    await versions(page).nth(1).click();
    await waitForFiles(page, GROUPS);
    await eventually(legend, [`1: north ${shasOf(mock, 'north')[1].slice(0, 8)}`, south, 'identyczne']);
    assert.deepEqual(problems, []);
  });
});

together('a choice that changes while something is loading', () => {
  test('a sign that a comparison is coming, from the first moment', async (t) => {
    const { page, problems } = await open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    const release = await hold(page, '**/versions');
    await groupButton(page, 'north', 1).click();
    await groupButton(page, 'south', 2).click();
    assert.equal(await status(page), 'porównuję… 0 z 6');
    assert.equal(await progress(page), '0%');
    await release();
    await waitForFiles(page, GROUPS);
    assert.equal(await progress(page), null);
    assert.deepEqual(problems, []);
  });

  test('a member that leaves on the way takes its part of the line with it', async (t) => {
    const { page, problems } = await open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    const release = await hold(page, '**/east/versions');
    await groupButton(page, 'north', 1).click();
    await groupButton(page, 'south', 2).click();
    await groupButton(page, 'east', 2).click();
    await groupButton(page, 'south', 2).click();
    await release();
    await waitForFiles(page, GROUPS);
    assert.deepEqual(await paths(page), ['app.mjs', 'only-east.txt', 'only-north.txt', 'README.md']);
    assert.equal(await progress(page), null);
    assert.deepEqual(problems, []);
  });

  test('a group is chosen before the versions of the repository are known', async (t) => {
    const { mock, page, problems } = await open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    const release = await hold(page, '**/south/versions');
    await repoButton(page, 'south').click();
    await groupButton(page, 'south', 1).click();
    assert.equal(await status(page), 'wczytuję…');
    await release();
    await waitForFiles(page, 'south');

    // Also when they could not be read.
    await repoButton(page, 'garden').click();
    await waitForFiles(page, 'Hostile');
    mock.fail('/north/versions', 500, 'internal');
    await repoButton(page, 'north').click();
    await title(page).getByText('błąd serwera').waitFor();
    for (let i = 0; i < 2; i += 1) {
      await groupButton(page, 'north', 1).click();
      await wait(page);
      assert.equal(await status(page), 'błąd serwera');
    }
    assert.deepEqual(problems, []);
  });

  test('a refresh in the background does not hide how far a comparison is', async (t) => {
    const { page, problems } = await open(t, { address: '#repo=garden', canRefresh: true });
    await waitForFiles(page, 'Hostile');
    const release = await hold(page, '**/south/history');
    const refreshed = page.waitForResponse('**/north/refresh');
    await groupButton(page, 'north', 1).click();
    await groupButton(page, 'south', 2).click();
    await refreshed;
    await wait(page);
    assert.equal((await paths(page)).length, 4);
    assert.equal(await status(page), 'porównuję… 5 z 6');
    await release();
    await waitForFiles(page, GROUPS);
    assert.deepEqual(problems, []);
  });

  test('files of unknown size are asked for again without clearing the comparison', async (t) => {
    const { page, problems } = await open(t, {
      prepare: (server) => { server.repos.get('south').commit('A big file', { 'big.bin': 1 }, { unknown: ['big.bin'] }); },
    });
    await waitForFiles(page, GROUPS);
    const release = await hold(page, /\/(versions|files\/\w+)$/);
    await repoButton(page, 'north').click();
    assert.equal((await paths(page)).length, 5);
    await release();
    await waitForFiles(page, GROUPS);
    assert.equal(await versions(page).count(), 3);
    assert.deepEqual(problems, []);
  });
});

together('answers that fail', () => {
  test('an error stays when the others answer after it, and says which repository it is about', async (t) => {
    const { mock, page, problems } = await open(t, {
      address: '#repo=south&g1=north&g2=south,east', prepare: (server) => server.fail('/south/files', 500, 'internal'),
    });
    const release = await hold(page, '**/east/files/*');
    await page.reload();
    await title(page).getByText('south: błąd serwera').waitFor();
    await release();
    await wait(page);
    assert.equal(await status(page), 'south: błąd serwera');
    assert.equal(await progress(page), null);
    mock.fail('/south/files');
    await refreshButton(page).click();
    await waitForFiles(page, GROUPS);

    // A repository without versions cannot be compared; it is named, too.
    await groupButton(page, 'meadow', 1).click();
    await title(page).getByText('meadow: to repo nie ma jeszcze żadnej wersji').waitFor();
    assert.equal(await page.locator('.file').count(), 0);
    await groupButton(page, 'meadow', 1).click();
    await waitForFiles(page, GROUPS);
    assert.deepEqual(problems, []);
  });

  test('the line about refreshing is about every member', async (t) => {
    const { mock, page, problems } = await open(t, { canRefresh: true });
    await waitForFiles(page, GROUPS);
    await eventually(() => refreshStatus(page).then((text) => text.startsWith('stan z ')), true);
    mock.fail('/north/refresh', 502, 'fetch_failed');
    const release = await hold(page, '**/north/refresh');
    const refreshed = page.waitForResponse('**/south/versions');
    await refreshButton(page).click();
    await refreshed;
    await wait(page);
    assert.equal(await refreshStatus(page), 'odświeżam…');
    await release();
    await eventually(() => refreshStatus(page).then((text) => text.replace(/\d.*/, '')), 'nie udało się odświeżyć: north, stan z ');
    assert.deepEqual(problems, []);
  });

  test('picked files of one repository do not mark versions of the next one', async (t) => {
    const { mock, page, problems } = await open(t, { address: '#repo=south' });
    await waitForFiles(page, 'south');
    await pointAtFile(page, 'app.mjs');
    await page.mouse.down();
    await page.mouse.up();
    await pointAtNothing(page);
    assert.deepEqual(await touchedVersions(page), [0, 1, 2]);
    mock.fail('/north/files', 500, 'internal');
    await repoButton(page, 'north').click();
    await title(page).getByText('błąd serwera').waitFor();
    await eventually(() => versions(page).count(), 3);
    await wait(page);
    assert.deepEqual(await touchedVersions(page), []);
    assert.deepEqual(problems, []);
  });

  test('a session that ended: coming back to the tab waits for the password, then all is refreshed', async (t) => {
    const { mock, page, problems } = await open(t, { canRefresh: true });
    await waitForFiles(page, GROUPS);
    await eventually(() => refreshStatus(page).then((text) => text.startsWith('stan z ')), true);
    mock.logOut();
    await refreshButton(page).click();
    await page.locator('main input').waitFor();
    await returnToTab(page);
    await wait(page);
    const asked = mock.requests.length;
    await logIn(mock, page);
    await waitForFiles(page, GROUPS);
    await eventually(() => mock.requests.slice(asked).filter((request) => request.endsWith('/refresh')).length, 2);
    await eventually(() => refreshStatus(page).then((text) => text.startsWith('stan z ')), true);
    assert.deepEqual(problems, []);
  });

  test('a session that ended while a comparison was beginning: the form goes away with the right password', async (t) => {
    const { mock, page, problems } = await open(t, { address: '#repo=south' });
    await waitForFiles(page, 'south');
    await groupButton(page, 'south', 2).click();
    const release = await hold(page, '**/north/versions');
    mock.fail('/refresh', 401, 'unauthorized');
    await groupButton(page, 'north', 1).click();
    await page.locator('main input').waitFor();
    await release();
    mock.fail('/refresh');
    await logIn(mock, page);
    await waitForFiles(page, GROUPS);
    assert.equal(await page.locator('main input').count(), 0);
    assert.deepEqual(problems, []);
  });
});

together('the history and the order by changes', () => {
  test('the list waits for the history, and changes only once', async (t) => {
    const { page, problems } = await open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    await pickOption(page, often);
    const releases = {};
    for (const id of ['north', 'south']) releases[id] = await hold(page, `**/${id}/history`);

    await repoButton(page, 'north').click();
    await versions(page).nth(2).waitFor();
    await wait(page);
    assert.deepEqual([await paths(page), await status(page)], [[], 'wczytuję…']);
    await releases.north();
    await waitForFiles(page, 'north');
    assert.deepEqual(await paths(page), ['app.mjs', 'only-north.txt', 'README.md']);

    // In a comparison of groups for the histories of all members.
    await groupButton(page, 'north', 1).click();
    await groupButton(page, 'south', 2).click();
    await eventually(() => status(page), 'porównuję… 5 z 6');
    assert.deepEqual(await paths(page), ['app.mjs', 'only-north.txt', 'README.md']);
    await releases.south();
    await waitForFiles(page, GROUPS);
    assert.deepEqual(await paths(page), ['app.mjs', 'only-north.txt', 'only-south.txt', 'README.md']);
    assert.deepEqual(problems, []);
  });

  test('a new order waits as well, and the old one stays until then', async (t) => {
    const { page, problems } = await open(t, { address: '#repo=garden', prepare: () => {} });
    const release = await hold(page, '**/garden/history');
    await page.reload();
    await waitForFiles(page, 'Hostile');
    await pickOption(page, 'największe');
    const largestFirst = await paths(page);
    await pickOption(page, often);
    assert.equal(await status(page), 'wczytuję…');
    await pickOption(page, 'liniowa'); // draws the list again
    assert.deepEqual(await paths(page), largestFirst);
    await pickOption(page, 'foldery');
    assert.equal(await status(page), '');
    await pickOption(page, often);
    await release();
    await waitForFiles(page, 'Hostile');
    assert.equal((await paths(page))[0], 'grows.txt');
    assert.deepEqual(problems, []);
  });

  test('without the history the list says so, and goes by directories', async (t) => {
    const { mock, page, problems } = await open(t, { prepare: (server) => server.fail('/north/history', 500, 'internal') });
    await waitForFiles(page, GROUPS);
    const byDirectories = await paths(page);
    await pickOption(page, 'największe');
    await pickOption(page, often);
    assert.equal(await status(page), 'north: brak historii zmian');
    assert.deepEqual(await paths(page), byDirectories);
    await pickOption(page, 'foldery');
    assert.equal(await status(page), '');
    await pickOption(page, often);
    mock.fail('/north/history');
    await refreshButton(page).click(); // without the remote, but the history is there
    await waitForFiles(page, GROUPS);
    await pointAtFile(page, 'app.mjs');
    assert.match(await pointedText(page), /zmieniany w 66\.7% → 66\.7% commitów/);
    assert.deepEqual(problems, []);
  });

  test('after a refresh with a new commit the list stays until the new history comes', async (t) => {
    const { mock, page, problems } = await open(t, { address: '#repo=south', canRefresh: true });
    await waitForFiles(page, 'south');
    await eventually(() => refreshStatus(page).then((text) => text.startsWith('stan z ')), true);
    await pickOption(page, often);
    const release = await hold(page, '**/south/history');
    mock.repos.get('south').commitUpstream('south has news', { 'fresh.txt': 10, 'README.md': 900 });
    await refreshButton(page).click();
    await versions(page).nth(3).waitFor();
    await wait(page);
    assert.deepEqual(await paths(page), ['app.mjs', 'only-south.txt', 'README.md']);
    assert.equal(await status(page), 'wczytuję…');
    await pointAtFile(page, 'app.mjs');
    assert.match(await pointedText(page), /\(2 z 3\)$/);
    await versions(page).first().hover();
    assert.doesNotMatch(await pointedText(page), /zmienionych plików/, 'not known yet');
    await release();
    await waitForFiles(page, 'south has news');
    assert.deepEqual(await paths(page), ['app.mjs', 'README.md', 'fresh.txt', 'only-south.txt']);
    assert.match(await pointedText(page), /2 zmienione pliki/);
    assert.deepEqual(problems, []);
  });

  test('a history that fails after a refresh leaves the one that was there', async (t) => {
    const { mock, page, problems } = await open(t, { address: '#repo=south', canRefresh: true });
    await waitForFiles(page, 'south');
    await versions(page).nth(1).click();
    await waitForFiles(page, 'south changes the app');
    await pickOption(page, often);
    mock.fail('/history', 500, 'internal');
    mock.repos.get('south').commitUpstream('south has news', { 'fresh.txt': 10 });
    const answer = page.waitForResponse('**/south/history');
    await refreshButton(page).click();
    await answer;
    await wait(page);
    await pointAtFile(page, 'app.mjs');
    assert.match(await pointedText(page), /\(1 z 2\)$/);
    await versions(page).first().click();
    await title(page).getByText('south: brak historii zmian').waitFor();
    assert.deepEqual(problems, []);
  });

  test('a history that comes while a version is pointed at', async (t) => {
    const { page, problems } = await open(t, { address: '#repo=garden' });
    const release = await hold(page, '**/garden/history');
    await page.reload();
    await waitForFiles(page, 'Hostile');
    await versions(page).nth(2).hover();
    assert.deepEqual(await litRows(page, 'files'), []);
    await release();
    await eventually(async () => (await litRows(page, 'files')).length, 4);
    assert.match(await pointedText(page), /5 zmienionych plików/);
    assert.deepEqual(problems, []);
  });
});

together('a click on a version before its history has come', () => {
  const picked = async (page) => (await pickedLines(page) ?? []).map((line) => line.split('  ')[0]);
  const openWithoutHistory = async (t, options) => {
    const opened = await open(t, { address: '#repo=south', ...options });
    const release = await hold(opened.page, '**/south/history');
    await opened.page.reload();
    await opened.page.locator('.file').first().waitFor();
    return { ...opened, release };
  };

  test('is not lost when a refresh brings new commits, and another history, in the meantime', async (t) => {
    const { mock, page, release, problems } = await openWithoutHistory(t);
    const [, middle] = shasOf(mock, 'south');
    await versions(page).nth(1).click();
    await waitForFiles(page, 'south changes the app');
    mock.failRefresh = false;
    mock.repos.get('south').commitUpstream('south has news', { 'fresh.txt': 10 });
    await refreshButton(page).click();
    await versions(page).nth(3).waitFor();
    await wait(page);
    assert.deepEqual(await picked(page), []);
    await release();
    await eventually(() => picked(page), ['app.mjs']);
    assert.deepEqual(await selectedShas(page), [middle]);
    assert.deepEqual(problems, []);
  });

  test('still counts when another member of the same comparison opens its list', async (t) => {
    const { page, release, problems } = await openWithoutHistory(t, { address: '#repo=south&g1=north&g2=south' });
    await versions(page).nth(1).click();
    await repoButton(page, 'north').click();
    await wait(page);
    await release();
    await eventually(() => picked(page), ['~ app.mjs']);
    assert.deepEqual(problems, []);
  });

  for (const [name, leave] of Object.entries({
    'groups were chosen': async (page) => {
      await groupButton(page, 'north', 1).click();
      await groupButton(page, 'south', 2).click();
    },
    'another repository was opened, also when this one is back': async (page) => {
      await repoButton(page, 'north').click();
      await waitForFiles(page, 'north');
      await repoButton(page, 'south').click();
      await waitForFiles(page, 'south');
    },
  })) test(`picks nothing when ${name}`, async (t) => {
    const { page, release, problems } = await openWithoutHistory(t);
    await versions(page).nth(1).click();
    await waitForFiles(page, 'south changes the app');
    await leave(page);
    await release();
    await waitForFiles(page, name.startsWith('groups') ? GROUPS : 'south');
    await versions(page).nth(1).hover();
    await eventually(async () => (await litRows(page, 'files')).length > 0, true); // the history is there
    assert.deepEqual(await picked(page), []);
    assert.deepEqual(problems, []);
  });
});

together('texts in place of files', () => {
  const colours = async (page) => Promise.all((await page.locator('.version .subject').all()).map(roleOf));

  test('after an error versions tell at once what is picked', async (t) => {
    const { mock, page, problems } = await open(t, { address: '#repo=south' });
    await waitForFiles(page, 'south');
    mock.fail('/files/', 500, 'internal');
    await versions(page).nth(1).click();
    await title(page).getByText('błąd serwera').waitFor();
    await eventually(() => touchedVersions(page), [0, 1, 2]); // all of them changed the app
    await versions(page).nth(0).click({ modifiers: ['Control'] });
    assert.deepEqual(await touchedVersions(page), []);
    await page.keyboard.down('Control');
    assert.deepEqual(await colours(page), Array(3).fill('current'), 'nothing to take away');
    await page.keyboard.up('Control');
    assert.deepEqual(problems, []);
  });

  test('beside a repository without versions, a click on the chosen version picks its files, and then changes nothing', async (t) => {
    const { mock, page, problems } = await open(t, { address: '#repo=south&g1=south&g2=meadow' });
    await title(page).getByText('meadow: to repo nie ma jeszcze żadnej wersji').waitFor();
    await eventually(() => refreshStatus(page).then((text) => text.startsWith('nie udało się odświeżyć: ')), true);
    await versions(page).first().click();
    await eventually(() => touchedVersions(page), [0, 1, 2]);
    assert.deepEqual(await colours(page), ['current', 'accent', 'accent']);
    const before = mock.requests.length;
    await versions(page).first().click();
    await wait(page);
    assert.deepEqual([mock.requests.slice(before), await touchedVersions(page)], [[], [0, 1, 2]]);

    // Another version can be chosen there, and the comparison begins as soon as there is something to compare with.
    await versions(page).nth(2).click();
    await eventually(() => colours(page), ['accent', 'accent', 'current']);
    mock.failRefresh = false;
    mock.repos.get('meadow').commitUpstream('Mow', { 'grass.txt': 5 });
    await refreshButton(page).click();
    await waitForFiles(page, GROUPS);
    assert.deepEqual(await paths(page), ['app.mjs', 'grass.txt', 'only-south.txt', 'README.md']);
    assert.deepEqual(problems, []);
  });

  test('a file that was pointed at is not after the password was asked for', async (t) => {
    const { mock, page, problems } = await open(t);
    await waitForFiles(page, GROUPS);
    await pointAtFile(page, 'only-north.txt');
    assert.match(await pointedText(page), /only-north\.txt/);
    mock.logOut();
    await refreshButton(page).evaluate((button) => button.click()); // the pointer stays
    await page.locator('main input').waitFor();
    await pointAtNothing(page);
    await logIn(mock, page);
    await waitForFiles(page, GROUPS);
    await versions(page).nth(2).waitFor();
    await eventually(() => refreshStatus(page).then((text) => text.startsWith('nie udało się')), true);
    assert.deepEqual([await pointedText(page), await litRows(page, 'files'), await litRows(page, 'versions')], ['', [], []]);
    assert.deepEqual(problems, []);
  });
});

together('marks and texts', () => {
  test('marks follow the size of the list and of its rows', async (t) => {
    const { page, problems } = await open(t, { address: '#repo=landscape' });
    await waitForFiles(page, /./);
    const { x, y } = await rowPlace(page, 10);
    await page.mouse.click(x + 300, y);
    await pointAtNothing(page);
    await eventually(async () => (await touchedVersions(page)).length > 0, true);
    const picked = await touchedVersions(page);
    await checkMarks(page, 'versions', { picked });
    await page.getByText('skróty', { exact: true }).click();
    await nextFrame(page);
    await checkMarks(page, 'versions', { picked }, 'less room for the list');
    await page.setViewportSize({ width: 1440, height: 700 });
    await nextFrame(page);
    await checkMarks(page, 'versions', { picked }, 'a lower window');

    // Rows of another height may be too many for the list, or few enough.
    await page.getByText('wyczyść', { exact: true }).click();
    await repoButton(page, 'garden').click();
    await waitForFiles(page, 'Hostile');
    await page.setViewportSize({ width: 1440, height: 500 });
    const marks = () => page.locator('.files + .marks > *').count();
    await versions(page).nth(2).focus();
    await page.keyboard.press('ArrowUp');
    await eventually(() => litRows(page, 'files'), []);
    await page.keyboard.press('ArrowDown');
    await eventually(async () => (await litRows(page, 'files')).length, 4);
    assert.equal(await marks(), 0);
    for (let i = 0; i < 24; i += 1) await page.keyboard.press('+');
    assert.ok(await marks() > 1);
    await checkMarks(page, 'files', { pointed: await litRows(page, 'files') }, 'higher rows');
    await page.keyboard.press('0');
    assert.equal(await marks(), 0);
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
