// Two groups of repositories compared as if each was one repository.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FakeRepo } from '../support/mock-server.mjs';
import {
  checkSquares, COLOURS, eventually, GUTTER, hold, litRows, pickedLines, pickOption, pickView, pixel, pointAtNothing, readPixels, rgb, rowPlace, selectedShas, setUp,
  THEMES, title, together, touchedVersions, versions, waitForFiles,
} from './browser.mjs';

const shared = setUp();

const GROUPS = 'porównanie grup repo';
const often = 'często zmieniane';

// Three repositories with a common beginning: the same README.md everywhere, a file that has another name in
// the south, and files that only one of them has.
function addRepos(server) {
  const add = (id) => {
    server.repos.set(id, new FakeRepo(id));
    return server.repos.get(id);
  };
  const contents = { 'README.md': 'readme', 'app.mjs': 'app', 'lib/old-name.mjs': 'moved', 'lib/new-name.mjs': 'moved' };
  const north = add('north');
  north.commit('North begins', { 'README.md': 1000, 'app.mjs': 4000, 'only-north.txt': 500, 'lib/old-name.mjs': 3000 }, { contents });
  north.commit('North changes the app', { 'app.mjs': 5000 });
  const south = add('south');
  south.commit('South begins', { 'README.md': 1000, 'app.mjs': 4000, 'lib/new-name.mjs': 3000 }, { contents });
  south.commit('South changes the app', { 'app.mjs': 6000 });
  south.commit('South gets a style', { 'south.css': 800 });
  add('east').commit('East begins', { 'README.md': 1000, 'app.mjs': 2000, 'east.html': 700 }, { contents: { 'README.md': 'readme' } });
}

// Opens the page with these repositories; refreshing fails unless told otherwise, so nothing is drawn again.
const open = (t, { prepare, canRefresh = false, ...options } = {}) => shared.open(t, {
  address: '#repo=north',
  prepare: (server) => { server.failRefresh = !canRefresh; addRepos(server); prepare?.(server); },
  ...options,
});

const repoButton = (page, repo) => page.locator('.repos').getByText(repo, { exact: true });
const groupButton = (page, repo, group) => page.getByRole('button', { name: `${repo}, grupa ${group}`, exact: true });
const hash = (page) => page.evaluate(() => location.hash);
const groupNote = (page) => page.locator('#panel > .note').first().evaluate((note) => (note.checkVisibility() ? note.textContent : null));
const facts = async (page) => (await page.locator('header .facts > :not(.legend)').allTextContents()).filter(Boolean);
const labels = (page) => page.locator('.file').evaluateAll((rows) => rows.map((row) => row.ariaLabel));
const rateBars = (page) => page.locator('.file .part[style*="--rate"]');
const message = (page, text) => title(page).getByText(text).waitFor();

// Which repositories are in which group, as the buttons say: { north: 1, south: 2 }.
const members = (page) => page.locator('.repo:not(.heading)').evaluateAll((rows) => Object.fromEntries(rows.flatMap((row) => {
  const [name, ...groups] = row.querySelectorAll('button');
  return groups.flatMap((button, index) => (button.ariaPressed === 'true' ? [[name.textContent, index + 1]] : []));
})));

const all = [
  '~ app.mjs, 4.9 KB → 5.9 KB south + 2.0 KB east',
  '+ east.html, 700 B east',
  '− only-north.txt, 500 B',
  'README.md, 1000 B, identyczny',
  '+ south.css, 800 B south',
  '+ lib/new-name.mjs, 2.9 KB south  taka sama treść: lib/old-name.mjs',
  '− lib/old-name.mjs, 2.9 KB  taka sama treść: lib/new-name.mjs',
];
const address = '#repo=south&g1=north&g2=south,east';

together('two groups of repositories', () => {
  test('from the buttons to the address, and back with the browser', async (t) => {
    const { page, problems } = await open(t, { address: '#repo=garden' });
    await waitForFiles(page, 'Hostile');
    assert.deepEqual(await members(page), {});
    assert.equal(await groupNote(page), null);

    // One group alone compares nothing.
    await groupButton(page, 'north', 1).click();
    assert.equal(await groupNote(page), 'wskaż jeszcze repo w grupie 2');
    assert.equal(await hash(page), '#repo=garden&g1=north');
    assert.deepEqual(await members(page), { north: 1 });
    await waitForFiles(page, 'Hostile');

    await groupButton(page, 'south', 2).click();
    await waitForFiles(page, GROUPS);
    assert.equal(await groupNote(page), null);
    assert.equal(await hash(page), '#repo=south&g1=north&g2=south', 'the list of versions belongs to one of the members');
    assert.equal(await repoButton(page, 'south').getAttribute('aria-pressed'), 'true');
    assert.equal(await versions(page).count(), 3);
    assert.equal((await labels(page)).length, 6);

    await groupButton(page, 'east', 2).click();
    await eventually(() => labels(page), all);
    assert.equal(await hash(page), address);
    assert.deepEqual(await members(page), { north: 1, south: 2, east: 2 });

    await page.reload();
    await waitForFiles(page, GROUPS);
    assert.deepEqual([await labels(page), await members(page), await hash(page)], [all, { north: 1, south: 2, east: 2 }, address]);

    await page.goBack();
    await eventually(async () => (await labels(page)).length, 6);
    assert.deepEqual(await members(page), { north: 1, south: 2 });
    await page.goBack();
    await waitForFiles(page, 'Hostile');
    assert.deepEqual(await members(page), { north: 1 });
    assert.equal(await groupNote(page), 'wskaż jeszcze repo w grupie 2');
    await page.goBack();
    await eventually(() => members(page), {});
    for (let i = 0; i < 3; i += 1) await page.goForward();
    await waitForFiles(page, GROUPS);
    await eventually(() => labels(page), all);
    assert.deepEqual(problems, []);
  });

  test('an address that makes no sense in part, and a repository in both groups', async (t) => {
    const { page, problems } = await open(t, { address: `#repo=garden&g1=north,nowhere,south@zzz&g2=south@${'0'.repeat(40)},east` });
    await message(page, GROUPS);
    assert.deepEqual(await members(page), { north: 1, south: 2, east: 2 }, 'the later group counts');
    await message(page, 'wybranej wersji już nie ma');
    await eventually(() => labels(page), all, 'the newest one takes its place');
    assert.deepEqual(problems, []);
  });

  test('the header: numbers of files, sizes of both groups and no history of one version', async (t) => {
    const { page, problems } = await open(t, { address });
    await waitForFiles(page, GROUPS);
    assert.deepEqual(await facts(page), ['tylko w grupie 1: 2', 'tylko w grupie 2: 3', 'różne: 1', 'identyczne: 1',
      'razem: 9.3 KB → 14.2 KB', 'największy plik: 5.9 KB']);
    // Everything is listed at first; only the differences on demand.
    const scope = page.locator('[aria-label=zakres] [aria-pressed=true]');
    assert.equal(await scope.innerText(), 'wszystkie');
    await pickOption(page, 'różnice');
    assert.deepEqual(await labels(page), all.filter((text) => !text.includes('identyczny')));
    assert.deepEqual(problems, []);
  });

  for (const [view, slot, gap] of [['bars', 6, 1], ['names', 24, 4]]) test(`a bar for each copy, in the colour of its repository: ${view}`, async (t) => {
    const { page, problems } = await open(t, { address });
    await waitForFiles(page, GROUPS);
    await pickView(page, view);
    await pointAtNothing(page);
    const measure = () => page.locator('.files').evaluate((list) => {
      const { left } = list.getBoundingClientRect();
      return Object.fromEntries([...list.querySelectorAll('.file')].map((row) => {
        const { top, height } = row.getBoundingClientRect();
        const name = row.querySelector('.name') ? [...row.querySelectorAll('.name .directory, .name .base')].map((part) => part.textContent).join('')
          : row.ariaLabel.replace(/^[+−~] /, '').replace(/, .*$/, '');
        return [name, {
          height,
          facts: [...row.querySelectorAll('.fact')].map((fact) => fact.textContent),
          parts: [...row.querySelectorAll('.part')].map((part) => {
            const box = part.getBoundingClientRect();
            return { look: [`${part.className.slice(5)}${part.style.width.includes('--rate') ? ' rate' : ''}`, box.top - top, Math.floor(box.height)], left: box.left - left, width: box.width };
          }),
        }];
      }));
    });
    // Two copies in one group share its slot; its half has 2 whole px in the view of bars.
    const [whole, half] = [slot - gap, slot / 2 - gap];
    const [older, south, east] = ['removed', 'added', 'ext1'];
    const sizes = {
      'app.mjs': [[older, 0, whole], [south, slot, half], [east, 1.5 * slot, half]],
      'east.html': [[east, slot, whole]],
      'only-north.txt': [[older, 0, whole]],
      'README.md': [['muted', 0, view === 'bars' ? 2 * whole : 2 * slot - gap]],
      'south.css': [[south, slot, whole]],
      'lib/new-name.mjs': [[south, slot, whole]],
      'lib/old-name.mjs': [[older, 0, whole]],
    };
    const looks = (rows) => Object.fromEntries(Object.entries(rows).map(([name, { parts }]) => [name, parts.map(({ look }) => look)]));
    const plain = await measure();
    assert.deepEqual(looks(plain), sizes);
    for (const { height } of Object.values(plain)) assert.equal(height, 2 * slot + (view === 'bars' ? 2 : 0));
    const lengths = plain['app.mjs'].parts.map(({ width }) => width);
    const inLog = [5000, 6000, 2000].map((size) => Math.log2(size + 1) / Math.log2(6001));
    lengths.forEach((width, index) => assert.ok(Math.abs(width / lengths[1] - inLog[index]) < 1e-3, 'one unit for all'));

    // As many bars again for how often each copy changes.
    await pickOption(page, often);
    const rates = {
      'app.mjs': [[`${older} rate`, 2 * slot, whole], [`${south} rate`, 3 * slot, half], [`${east} rate`, 3.5 * slot, half]],
      'east.html': [[`${east} rate`, 3 * slot, whole]],
      'only-north.txt': [[`${older} rate`, 2 * slot, whole]],
      'README.md': [[`${older} rate`, 2 * slot, whole], [`${south} rate`, 3 * slot, half], [`${east} rate`, 3.5 * slot, half]],
      'south.css': [[`${south} rate`, 3 * slot, whole]],
      'lib/new-name.mjs': [[`${south} rate`, 3 * slot, whole]],
      'lib/old-name.mjs': [[`${older} rate`, 2 * slot, whole]],
    };
    const rated = await measure();
    assert.deepEqual(looks(rated), Object.fromEntries(Object.keys(sizes).map((name) => [name, [...sizes[name], ...rates[name]]])));
    assert.equal(Object.keys(rated)[0], 'app.mjs', 'the highest rate of all copies counts');
    const [inNorth, inSouth, inEast] = rated['app.mjs'].parts.slice(3).map(({ width }) => width);
    assert.ok(Math.abs(inSouth / inNorth - (1 / 3) / (1 / 2)) < 1e-3 && inEast === 0, 'changed in 1 of 2, 1 of 3 and 0 of 1 commits');
    if (view === 'names') {
      assert.deepEqual(rated['app.mjs'].facts, ['4.9 KB → 5.9 KB south + 2.0 KB east',
        'zmieniany w 50% commitów (1 z 2)', 'zmieniany w 33.3% + 0% commitów (1 z 3 + 0 z 1)']);
      assert.deepEqual(rated['south.css'].facts, ['800 B south', 'zmieniany w 0% commitów (0 z 1)']);
    }
    assert.deepEqual(problems, []);
  });

  test('the legend names the repositories and the versions', async (t) => {
    const { mock, page, problems } = await open(t, { address });
    await waitForFiles(page, GROUPS);
    const legend = () => page.locator('.legend > span').evaluateAll((items) => items.map((item) => [item.textContent, getComputedStyle(item.firstChild).backgroundColor]));
    const [removed, added, ext1, ext2, muted] = ['removed', 'added', 'ext1', 'ext2', 'muted'].map((role) => rgb(COLOURS.dark[role]));
    assert.deepEqual(await legend(), [['1: north', removed], ['2: south', added], ['2: east', ext1], ['identyczne', muted]]);
    await groupButton(page, 'garden', 1).click();
    await eventually(legend, [['1: garden', removed], ['1: north', ext1], ['2: south', added], ['2: east', ext2], ['identyczne', muted]]);
    // The colours of the bars are the same as in the legend.
    const colours = await page.locator('.file').filter({ has: page.locator('.part:nth-of-type(3)') }).first().locator('.part')
      .evaluateAll((parts) => parts.map((part) => getComputedStyle(part).backgroundColor));
    assert.deepEqual(new Set(colours).size, colours.length);
    // Two versions of one repository work in the same way.
    await repoButton(page, 'landscape').click();
    await page.locator('.file').nth(100).waitFor();
    await repoButton(page, 'south').click();
    await waitForFiles(page, 'South gets');
    await versions(page).nth(2).locator('.check').click();
    await waitForFiles(page, '→');
    const [newest,, oldest] = mock.repos.get('south').versions().versions.map(({ sha }) => sha.slice(0, 8));
    assert.deepEqual(await legend(), [[oldest, removed], [newest, added], ['identyczne', muted]]);
    assert.deepEqual(problems, []);
  });

  test('a pressed button has a frame in the colour of its group, and the text of every one says that it can be clicked', async (t) => {
    const { page } = await open(t, { address });
    await waitForFiles(page, GROUPS);
    const [bg, accent, removed, added] = ['bg', 'accent', 'removed', 'added'].map((role) => rgb(COLOURS.dark[role]));
    const look = (repo, group) => groupButton(page, repo, group).evaluate((button) => {
      const { color, backgroundColor, outlineStyle, outlineWidth, outlineColor, outlineOffset } = getComputedStyle(button);
      return [color, backgroundColor, ...(outlineStyle === 'none' ? [] : [`${outlineStyle} ${outlineWidth} ${outlineOffset}`, outlineColor])];
    });
    assert.deepEqual(await look('north', 1), [accent, bg, 'solid 2px -2px', removed]);
    assert.deepEqual(await look('south', 2), [accent, bg, 'solid 2px -2px', added]);
    for (const [repo, group] of [['north', 2], ['south', 1], ['garden', 1], ['garden', 2]]) assert.deepEqual(await look(repo, group), [accent, bg]);
    // Between the two there is a slash, which is not one of the things to choose from.
    assert.deepEqual(new Set(await page.locator('.groups').allTextContents()), new Set(['1/2']));
    assert.deepEqual(await page.locator('.groups').first().evaluate((group) => [...group.children].map(({ tagName, ariaHidden }) => [tagName, ariaHidden])),
      [['BUTTON', null], ['SPAN', 'true'], ['BUTTON', null]]);
  });

  test('the buttons stand next to the first line of a long name', async (t) => {
    const { page } = await open(t, { prepare: (server) => { server.repos.get('north').name = 'a-repository-with-a-name-that-tells-everything-about-what-is-in-it'; } });
    await waitForFiles(page, 'North');
    await groupButton(page, 'a-repository-with-a-name-that-tells-everything-about-what-is-in-it', 1).click();
    const rows = await page.locator('.repo:not(.heading)').evaluateAll((all) => all.map((row) => {
      const { top, height } = row.getBoundingClientRect();
      return [height, ...[...row.querySelectorAll('.groups > *')].map((each) => {
        const box = each.getBoundingClientRect();
        return [box.top - top, box.height];
      })];
    }));
    assert.deepEqual(rows.map(([height]) => height > 18), rows.map((_, index) => index === 3), 'one name takes two lines');
    for (const [, ...items] of rows) assert.deepEqual(items, Array(3).fill([0, 18]));
  });

  test('a click on a version changes it in the group', async (t) => {
    const { mock, page, problems } = await open(t, { address });
    await waitForFiles(page, GROUPS);
    const shas = Object.fromEntries(['north', 'south'].map((id) => [id, mock.repos.get(id).versions().versions.map(({ sha }) => sha)]));
    const app = async () => (await labels(page)).find((text) => text.includes('app.mjs'));
    assert.deepEqual(await selectedShas(page), [shas.south[0]]);

    await versions(page).nth(2).click();
    await eventually(app, '~ app.mjs, 4.9 KB → 3.9 KB south + 2.0 KB east');
    assert.deepEqual(await selectedShas(page), [shas.south[2]]);
    assert.ok((await hash(page)).endsWith(`&g1=north&g2=south@${shas.south[2]},east`), await hash(page));
    assert.ok(!(await labels(page)).some((text) => text.includes('south.css')), 'the whole version is replaced');
    // Two versions of one member are never compared here: a dot or Shift also only changes the version.
    await versions(page).nth(1).locator('.check').click();
    await eventually(app, '~ app.mjs, 4.9 KB → 5.9 KB south + 2.0 KB east');
    assert.deepEqual(await selectedShas(page), [shas.south[1]]);
    await versions(page).nth(2).click({ modifiers: ['Shift'] });
    await eventually(app, '~ app.mjs, 4.9 KB → 3.9 KB south + 2.0 KB east');
    assert.deepEqual(await selectedShas(page), [shas.south[2]]);
    await versions(page).nth(0).click({ modifiers: ['Control'] });
    assert.deepEqual(await selectedShas(page), [shas.south[2]], 'Ctrl changes only what is picked');

    // Another member has a list and a choice of its own; the comparison stays on the screen.
    const files = () => mock.requests.filter((request) => request.includes('/files/')).length;
    const asked = files();
    await repoButton(page, 'north').click();
    await versions(page).filter({ hasText: 'North begins' }).waitFor();
    assert.deepEqual(await selectedShas(page), [shas.north[0]]);
    assert.equal(await app(), '~ app.mjs, 4.9 KB → 3.9 KB south + 2.0 KB east');
    assert.equal(files(), asked, 'nothing is asked for again');
    await versions(page).nth(1).click();
    await eventually(app, '~ app.mjs, 3.9 KB → 3.9 KB south + 2.0 KB east');
    await repoButton(page, 'south').click();
    await versions(page).filter({ hasText: 'South begins' }).waitFor();
    assert.deepEqual(await selectedShas(page), [shas.south[2]], 'the choice is not lost');

    // Without the member that differs the oldest versions have the same app.
    await groupButton(page, 'east', 2).click();
    await eventually(app, 'app.mjs, 3.9 KB, identyczny');
    const both = `&g1=north@${shas.north[1]}&g2=south@${shas.south[2]}`;
    assert.ok((await hash(page)).endsWith(both), await hash(page));
    await page.reload();
    await waitForFiles(page, GROUPS);
    assert.equal(await app(), 'app.mjs, 3.9 KB, identyczny');
    assert.deepEqual(await selectedShas(page), [shas.south[2]]);
    // The newest version is not named in the address, so that it stays the newest one.
    await versions(page).nth(0).click();
    await eventually(app, '~ app.mjs, 3.9 KB → 5.9 KB');
    assert.ok((await hash(page)).endsWith(`&g1=north@${shas.north[1]}&g2=south`), await hash(page));
    await page.goBack();
    await eventually(app, 'app.mjs, 3.9 KB, identyczny');
    assert.deepEqual(await selectedShas(page), [shas.south[2]]);
    assert.deepEqual(problems, []);
  });

  test('ways out: a button pressed again, the last member, another repository', async (t) => {
    const { page, problems } = await open(t, { address });
    await waitForFiles(page, GROUPS);
    // From one group to the other.
    await groupButton(page, 'east', 1).click();
    await eventually(() => members(page), { north: 1, south: 2, east: 1 });
    await eventually(async () => (await labels(page))[0], '~ app.mjs, 4.9 KB north + 2.0 KB east → 5.9 KB');
    // Without the last member of a group there is no comparison, but the other group stays.
    await groupButton(page, 'south', 2).click();
    await waitForFiles(page, 'South gets');
    assert.deepEqual(await members(page), { north: 1, east: 1 });
    assert.equal(await groupNote(page), 'wskaż jeszcze repo w grupie 2');
    assert.deepEqual(await labels(page), ['app.mjs, 5.9 KB', 'README.md, 1000 B', 'south.css, 800 B', 'lib/new-name.mjs, 2.9 KB']);
    assert.equal(await page.locator('.legend').innerText().then((text) => text.includes('north')), false);
    await page.goBack();
    await waitForFiles(page, GROUPS);

    // A repository from outside ends the comparison and empties both groups.
    await repoButton(page, 'garden').click();
    await waitForFiles(page, 'Hostile');
    assert.deepEqual(await members(page), {});
    assert.equal(await groupNote(page), null);
    assert.equal(await hash(page), '#repo=garden');
    await page.goBack();
    await waitForFiles(page, GROUPS);
    assert.deepEqual(await members(page), { north: 1, south: 2, east: 1 });
    // With one group only, picking a repository keeps it.
    await groupButton(page, 'south', 2).click();
    await waitForFiles(page, 'South gets');
    await repoButton(page, 'garden').click();
    await waitForFiles(page, 'Hostile');
    assert.deepEqual(await members(page), { north: 1, east: 1 });
    assert.deepEqual(problems, []);
  });

  test('a comparison of two versions gives way to groups, and the other way round', async (t) => {
    const { mock, page, problems } = await open(t, { address: '#repo=south' });
    await waitForFiles(page, 'South gets');
    await versions(page).nth(2).locator('.check').click();
    await waitForFiles(page, '→');
    await groupButton(page, 'south', 1).click();
    assert.match(await title(page).innerText(), /→/);
    await groupButton(page, 'east', 2).click();
    await waitForFiles(page, GROUPS);
    assert.deepEqual(await selectedShas(page), [mock.repos.get('south').head], 'a member takes part with one version');
    assert.equal((await labels(page))[0], '~ app.mjs, 5.9 KB → 2.0 KB');
    await page.goBack();
    await waitForFiles(page, '→');
    assert.equal((await selectedShas(page)).length, 2);
    assert.deepEqual(problems, []);
  });
});

together('groups that are loading', () => {
  const progress = (page) => page.locator('.progress').evaluate((line) => {
    if (!line.checkVisibility()) return null;
    const { left, top, width, height } = line.getBoundingClientRect();
    const view = document.querySelector('#view').getBoundingClientRect();
    if (left !== view.left || top !== view.top || height !== 2) return 'not at the top of the view';
    return Math.round((width / view.width) * 100);
  });
  const status = (page) => page.locator('header .status').innerText();

  test('a line at the top shows how far it is, first without and then with the files', async (t) => {
    const { page, problems } = await open(t, { address });
    const releases = [await hold(page, '**/files/*'), await hold(page, '**/north/history')];
    await page.reload();
    // The versions, the files and the history of each of three members. The histories of two come at once.
    await eventually(() => progress(page), Math.round((5 / 9) * 100));
    assert.equal(await status(page), 'porównuję… 5 z 9');
    assert.equal(await page.locator('.file').count(), 0);
    await releases[0]();
    await page.locator('.file').first().waitFor();
    assert.deepEqual(await labels(page), all);
    assert.deepEqual([await progress(page), await status(page)], [Math.round((8 / 9) * 100), 'porównuję… 8 z 9'], 'the last history is on its way');
    assert.equal(await page.locator('.progress').evaluate((line) => getComputedStyle(line).backgroundColor), rgb(COLOURS.dark.fg));
    await releases[1]();
    await eventually(() => progress(page), null);
    assert.equal(await status(page), '');
    assert.deepEqual(problems, []);
  });

  test('the order by changes waits for all histories', async (t) => {
    const { page, problems } = await open(t, { address });
    const release = await hold(page, '**/east/history');
    await page.reload();
    await page.locator('.file').first().waitFor();
    await pickOption(page, often);
    assert.equal(await rateBars(page).count(), 0);
    assert.deepEqual(await labels(page), all);
    await release();
    await rateBars(page).first().waitFor({ state: 'attached' });
    assert.equal(await rateBars(page).count(), 11, 'one for every copy');
    assert.deepEqual(problems, []);
  });

  test('another choice in the meantime wins, and leaves no line behind', async (t) => {
    const { page, problems } = await open(t, { address });
    await waitForFiles(page, GROUPS);
    const release = await hold(page, '**/north/files/*');
    await repoButton(page, 'north').click();
    await versions(page).filter({ hasText: 'North begins' }).waitFor();
    await versions(page).nth(1).click();
    await eventually(async () => (await progress(page)) > 0, true);
    assert.deepEqual(await labels(page), all, 'the files stay until others come');
    await repoButton(page, 'garden').click();
    await waitForFiles(page, 'Hostile');
    assert.equal(await progress(page), null);
    await release();
    await page.waitForTimeout(300);
    assert.equal(await status(page), '');
    assert.match(await title(page).innerText(), /Hostile/);
    assert.deepEqual(problems, []);
  });

  for (const part of ['files', 'versions']) test(`one repository that cannot be read: an error, and a way back: ${part}`, async (t) => {
    const { mock, page, problems } = await open(t, { address, prepare: (server) => server.fail(`/east/${part}`, 500, 'internal') });
    await message(page, 'błąd serwera');
    assert.equal(await page.locator('.file').count(), 0);
    assert.equal(await progress(page), null);
    assert.deepEqual(await members(page), { north: 1, south: 2, east: 2 });
    // Without it the others can be compared.
    await groupButton(page, 'east', 2).click();
    await waitForFiles(page, GROUPS);
    assert.equal((await labels(page)).length, 6);
    await groupButton(page, 'east', 2).click();
    await message(page, 'błąd serwera');
    // It is asked for again, also when the remote does not answer.
    mock.fail(`/east/${part}`);
    await page.getByText('odśwież', { exact: true }).click();
    await waitForFiles(page, GROUPS);
    await eventually(() => labels(page), all);
    assert.deepEqual(problems, []);
  });

  test('a history that cannot be read does not spoil the comparison', async (t) => {
    const { page, problems } = await open(t, { address, prepare: (server) => server.fail('/east/history', 500, 'internal') });
    await waitForFiles(page, GROUPS);
    assert.deepEqual(await labels(page), all);
    await pickOption(page, often);
    assert.equal(await rateBars(page).count(), 0);
    assert.deepEqual(await labels(page), all, 'the order of directories');
    assert.deepEqual(problems, []);
  });

  test('a session that ends on the way: after logging in the same groups are compared', async (t) => {
    const { mock, page, problems } = await open(t, { address });
    const release = await hold(page, '**/files/*');
    await page.reload();
    await eventually(async () => (await progress(page)) > 0, true);
    mock.fail('/north/files/', 401, 'unauthorized');
    mock.logOut();
    await versions(page).nth(1).click();
    await release();
    const input = page.locator('main input[type=password]');
    await input.waitFor();
    assert.equal(await page.locator('.version, .file, .repos button').count(), 0);
    assert.equal(await page.locator('.note').evaluateAll((notes) => notes.filter((note) => note.checkVisibility()).length), 0);
    mock.fail('/north/files/');
    await input.fill(mock.password);
    await input.press('Enter');
    await waitForFiles(page, GROUPS);
    assert.deepEqual(await members(page), { north: 1, south: 2, east: 2 });
    const [, second] = mock.repos.get('south').versions().versions;
    assert.deepEqual(await selectedShas(page), [second.sha]);
    assert.equal(await page.locator('.progress').isVisible(), false);
    assert.deepEqual(problems, []);
  });
});

together('groups and what is new', () => {
  test('all members are refreshed; the newest versions follow, a chosen one stays', async (t) => {
    const { mock, page, problems } = await open(t, { address, canRefresh: true });
    await waitForFiles(page, GROUPS);
    const refreshed = () => mock.requests.filter((request) => request.endsWith('/refresh')).map((request) => request.split('/')[3]).sort();
    await eventually(refreshed, ['east', 'north', 'south']);
    await versions(page).nth(1).click(); // before the style
    await eventually(async () => (await labels(page)).length, all.length - 1);
    for (const id of ['north', 'south', 'east']) mock.repos.get(id).commitUpstream(`News in the ${id}`, { [`${id}-news.txt`]: 10 });
    await page.getByText('odśwież', { exact: true }).click();
    await eventually(async () => (await labels(page)).filter((text) => text.includes('news')), ['+ east-news.txt, 10 B east', '− north-news.txt, 10 B']);
    await eventually(() => versions(page).count(), 4);
    const [, , chosen] = mock.repos.get('south').versions().versions;
    assert.deepEqual(await selectedShas(page), [chosen.sha]);
    await eventually(refreshed, ['east', 'east', 'north', 'north', 'south', 'south']);
    assert.deepEqual(problems, []);
  });

  test('picked files stay for as long as groups are compared, with the names of repositories', async (t) => {
    const { page, problems } = await open(t, { address });
    await waitForFiles(page, GROUPS);
    for (const index of [6, 0, 3]) {
      const { x, y } = await rowPlace(page, index);
      await page.mouse.click(x + 300, y);
    }
    assert.deepEqual(await pickedLines(page), ['~ app.mjs  4.9 KB → 5.9 KB south + 2.0 KB east', 'README.md  1000 B, identyczny',
      '− lib/old-name.mjs  2.9 KB  taka sama treść: lib/new-name.mjs']);
    await groupButton(page, 'north', 1).click();
    await waitForFiles(page, 'South gets');
    assert.equal(await pickedLines(page), null, 'one version is another place');
    await groupButton(page, 'north', 1).click();
    await waitForFiles(page, GROUPS);
    const { x, y } = await rowPlace(page, 0);
    await page.mouse.click(x + 300, y);
    await groupButton(page, 'east', 2).click();
    await eventually(() => pickedLines(page), ['~ app.mjs  4.9 KB → 5.9 KB'], 'another member is not another place');
    assert.deepEqual(problems, []);
  });

  test('files and versions of the open member stand out together', async (t) => {
    const { page, problems } = await open(t, { address });
    await waitForFiles(page, GROUPS);
    await versions(page).nth(1).hover();
    await eventually(() => litRows(page, 'files'), [0]);
    await versions(page).nth(2).hover();
    assert.deepEqual(await litRows(page, 'files'), [0, 3, 5]);
    const { x, y } = await rowPlace(page, 0);
    await page.mouse.move(x + 300, y);
    assert.deepEqual([await litRows(page, 'files'), await litRows(page, 'versions'), await touchedVersions(page)], [[0], [1, 2], []]);
    // White bars belong to the commits of the member whose list is open.
    await page.mouse.click(x + 300, y);
    assert.deepEqual(await touchedVersions(page), [1, 2]);
    await repoButton(page, 'north').click();
    await versions(page).filter({ hasText: 'North begins' }).waitFor();
    await eventually(() => touchedVersions(page), [0, 1], 'now those of the other member');
    assert.deepEqual([await litRows(page, 'files'), await litRows(page, 'versions')], [[], []]);
    await page.mouse.move(x + 300, y);
    assert.deepEqual([await litRows(page, 'versions'), await touchedVersions(page)], [[0, 1], [0, 1]]);
    // Without a comparison this is another place, where nothing is picked.
    await groupButton(page, 'north', 1).click();
    await waitForFiles(page, 'North changes');
    assert.deepEqual([await touchedVersions(page), await litRows(page, 'versions')], [[], []]);
    assert.deepEqual(problems, []);
  });

  for (const theme of THEMES) test(`two squares before every row, at any height and in both views: ${theme}`, async (t) => {
    const { page, problems } = await open(t, { address, theme });
    await waitForFiles(page, GROUPS);
    const place = async (index) => {
      const { x, y } = await rowPlace(page, index);
      return [x + 300, y];
    };
    await page.mouse.click(...await place(1));
    const check = async (heights, message) => {
      const checkBoth = (files, others) => checkSquares(page, {
        files: { rows: [0, 1, 2, 3], height: heights.file, picked: [1], lit: files },
        versions: { rows: [0, 1, 2], height: heights.version, picked: [0], lit: others },
      }, message);
      for (const [index, others] of [[1, []], [0, [1, 2]], [3, [2]]]) { // picked but not from here, and only pointed at
        await page.mouse.move(...await place(index));
        await checkBoth([index], others);
      }
      for (const [index, files] of [[0, []], [1, [0]], [2, [0, 3]]]) {
        await versions(page).nth(index).hover();
        await checkBoth(files, [index]);
      }
    };
    for (const [key, times, height] of [['0', 1, 6], ['-', 4, 2], ['+', 28, 30]]) {
      for (let i = 0; i < times; i += 1) await page.keyboard.press(key);
      await check({ file: 2 * height - 1, version: height - 1 }, `${height} px`);
    }
    await pickView(page, 'names');
    await check({ file: 'a file with a name', version: 'a version with a name' }, 'names');
    assert.deepEqual(problems, []);
  });

  // The colours of a row from the top, where bars begin.
  async function columnsOf(t) {
    const { page } = await open(t, { address });
    await waitForFiles(page, GROUPS);
    await pointAtNothing(page);
    const { x, y } = await page.locator('.files').boundingBox();
    const { width, pixels } = await readPixels(page, { x: x + GUTTER.files, y, width: 20, height: 7 * 14 });
    return (index) => Array.from({ length: 14 }, (_, line) => pixels[(index * 14 + line) * width]);
  }
  const [bg, removed, added, ext1, muted] = ['bg', 'removed', 'added', 'ext1', 'muted'].map((role) => pixel(COLOURS.dark[role]));
  const lines = (...counts) => counts.flatMap(([count, colour]) => Array(count).fill(colour));

  test('what is painted: a whole slot, and one bar twice as high in the place of two', async (t) => {
    const column = await columnsOf(t);
    assert.deepEqual(column(1), lines([6, bg], [5, ext1], [3, bg]));
    assert.deepEqual(column(3), lines([10, muted], [4, bg]));
  });

  test('what is painted: halves of a slot with a gap between them', async (t) => {
    const column = await columnsOf(t);
    assert.deepEqual(column(0), lines([5, removed], [1, bg], [2, added], [1, bg], [2, ext1], [3, bg]));
  });
});
