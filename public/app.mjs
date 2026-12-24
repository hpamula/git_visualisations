// State and behaviour: which repository and versions are shown, when data is loaded and refreshed.
/* global theme */
import { api, ApiError } from './api.mjs';
import { createColors } from './colors.mjs';
import { button, choice, el, isRemoving, slashed, visible } from './dom.mjs';
import { createView } from './files.mjs';
import { createHistory } from './history.mjs';
import { createShortcuts } from './shortcuts.mjs';
import { errorText, strings } from './strings.mjs';
import { createVersionList, pick } from './versions.mjs';

const REFRESH_INTERVAL = 30_000; // ms, for refreshing without being asked
const RETRY_INTERVAL = 10_000; // ms, for asking again about sizes that were not there yet
const RETRIES = 3;
const LATEST = 'latest'; // stands in the address for the tip of the default branch

// Versions are chosen by their sha, the newest one always as LATEST: so it is followed when new ones come.
const state = {
  repos: [],
  repo: null, // whose versions are listed; null while the password is asked for
  selected: [LATEST], // one or two versions, in the order of picking
  groups: new Map(), // repo id -> { group: 1 | 2, sha }, for comparing groups of repositories
  gone: new Set(), // ids of repositories whose chosen version is not there any more
};

// ---- Panel

const repoBox = el('div', { class: 'repos', role: 'group', 'aria-label': strings.repos });
const groupsNote = el('div', { class: 'note', role: 'status', hidden: '' });
const refreshButton = button(strings.refresh, () => refreshAll({ asked: true }));
const refreshStatus = el('span', { role: 'status' });
const refreshRow = el('div', { class: 'refresh', hidden: '' }, refreshButton, refreshStatus);
const sizesNote = el('div', { class: 'note', hidden: '' });
const versionList = createVersionList(
  (sha, what) => {
    if (what !== 'remove') select(pick(selectedShas(), sha, what === 'join'));
    if (what !== 'join') pickFilesOf(sha, what === 'show');
  },
  (version) => {
    const paths = version ? historyOf(state.repo.id, version.sha)?.pathsOf(version.sha) ?? null : null;
    if (paths) version.details.push(strings.touchedFiles(paths.size));
    view.showVersionName(version);
    view.mark(paths);
  },
  // One step back for the whole way, not for each arrow.
  (shas, isNew) => select(shas, isNew ? 'pushState' : 'replaceState'),
);
const themes = choice(strings.theme, theme.names.map((name) => [name, strings.themes[name]]), theme.choose);
const colors = createColors();
const shortcuts = createShortcuts();
// One at a time, so that the list of versions keeps its place.
for (const [one, other] of [[colors, shortcuts], [shortcuts, colors]]) {
  one.toggle.addEventListener('click', () => { if (!one.body.hidden && !other.body.hidden) other.toggle.click(); });
}
theme.onChange(() => themes.set(theme.current()));
themes.set(theme.current());

const panel = document.getElementById('panel');
panel.append(
  repoBox, groupsNote, refreshRow, versionList.element, sizesNote, colors.body, shortcuts.body,
  el('div', { class: 'settings' }, themes.element, shortcuts.toggle, colors.toggle));

const view = createView(document.getElementById('view'), {
  onDisplay: versionList.setDisplay,
  onPoint: versionList.pointAtNone,
  onLeave: versionList.pointAtFocus,
  onPicked(paths, isLocked) {
    marked.picked = paths;
    areLocked = isLocked;
    markVersions('picked');
    showIdle();
  },
  onPointed(paths) {
    marked.pointed = paths;
    markVersions('pointed');
  },
  historyOf,
  isHistoryComing: (id) => histories.get(id)?.isComing ?? false,
});
versionList.setDisplay(view.display());

// ---- The frame around what has the focus is for those who move with Tab: another key after a click shows none

const setTabbing = (isTabbing) => document.documentElement.toggleAttribute('data-tabbing', isTabbing);
addEventListener('keydown', (event) => { if (event.key === 'Tab') setTabbing(true); }, true);
addEventListener('pointerdown', () => setTabbing(false), true);

// ---- With Ctrl, or Command, clicks take files away, and until it goes up colours tell what such a click would change

const setRemoving = (isOn) => document.documentElement.toggleAttribute('data-removing', isOn);
for (const type of ['keydown', 'keyup', 'pointermove', 'pointerdown']) {
  addEventListener(type, (event) => setRemoving(isRemoving(event)), true);
}
addEventListener('blur', () => setRemoving(false)); // the key may go up in another window

// ---- Keys that work everywhere, except where text is typed

const STEPS = { '+': 1, '=': 1, '-': -1, 0: 0 }; // px of the height of bars; 0 is the default height

document.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.altKey || event.metaKey) return;
  if (event.target.matches("input[type='text'], input[type='password']")) return;
  if (event.key.toLowerCase() === 'b') {
    if (event.repeat) return;
    panel.hidden = !panel.hidden; // not remembered: reloading the page always brings it back
  } else if (Object.hasOwn(STEPS, event.key)) view.changeHeight(STEPS[event.key]);
  else return;
  event.preventDefault();
});

// ---- Requests: a newer one of the same kind cancels the older, so a late answer never wins

const running = {};
let retryTimer = null;

function cancel(...kinds) {
  for (const kind of kinds) running[kind]?.abort();
  if (kinds.includes('files')) clearTimeout(retryTimer);
}

function newest(kind, request) {
  cancel(kind);
  running[kind] = new AbortController();
  return request(running[kind].signal);
}

function onError(error, show) {
  if (error.name === 'AbortError') return;
  if (!(error instanceof ApiError)) throw error;
  if (error.status === 401) askForPassword();
  else show(errorText(error.code));
}

// ---- Address: #repo=<id>&v=<sha or latest>,<sha or latest>
// A comparison of groups adds &g1=<id>,<id>@<sha>&g2=<id>; a repository without a sha takes part with its
// newest version.

const isSha = (text) => /^[0-9a-f]{40}$/.test(text);

function readGroups(parameters) {
  const groups = new Map();
  for (const group of [1, 2]) {
    for (const member of (parameters.get(`g${group}`) ?? '').split(',')) {
      const [id, sha = LATEST] = member.split('@');
      if (state.repos.some((repo) => repo.id === id)) groups.set(id, { group, sha: isSha(sha) ? sha : LATEST });
    }
  }
  return groups;
}

function readAddress() {
  const parameters = new URLSearchParams(location.hash.slice(1));
  const selected = (parameters.get('v') ?? '').split(',')
    .filter((sha) => sha === LATEST || isSha(sha));
  return {
    repo: state.repos.find((repo) => repo.id === parameters.get('repo')) ?? state.repos[0],
    selected: selected.length ? [...new Set(selected)].slice(0, 2) : [LATEST],
    groups: readGroups(parameters),
  };
}

function writeAddress(method) {
  let hash = `#repo=${encodeURIComponent(state.repo.id)}`;
  if (state.selected.join() !== LATEST) hash += `&v=${state.selected.join()}`;
  for (const group of [1, 2]) {
    const members = membersOf(group).map(({ id }) => {
      const { sha } = state.groups.get(id);
      return encodeURIComponent(id) + (sha === LATEST ? '' : `@${sha}`);
    });
    if (members.length) hash += `&g${group}=${members.join()}`;
  }
  if (hash !== location.hash) history[method](null, '', hash);
}

// ---- Repositories and versions

function showRepos() {
  const groupButton = (repo, group) => button(String(group), () => toggleGroup(repo, group), {
    class: group === 1 ? 'first' : 'second', 'aria-label': strings.inGroup(visible(repo.name), group),
  });
  const heading = el('div', { class: 'repo heading' }, strings.groups);
  repoBox.replaceChildren(...(state.repos.length > 1 ? [heading] : []), ...state.repos.map((repo) => el('div', { class: 'repo' },
    button(visible(repo.name), () => pickRepo(repo)),
    ...(state.repos.length > 1 ? [el('div', { class: 'groups' }, ...slashed([groupButton(repo, 1), groupButton(repo, 2)]))] : []))));
}

function markRepos() {
  const rows = [...repoBox.children].slice(-state.repos.length);
  state.repos.forEach((repo, index) => {
    const [name, ...groups] = rows[index].querySelectorAll('button');
    name.setAttribute('aria-pressed', String(isOpen(repo))); // a click on one that could not be read tries again
    groups.forEach((item, at) => item.setAttribute('aria-pressed', String(state.groups.get(repo.id)?.group === at + 1)));
  });
  const missing = [1, 2].filter((group) => !membersOf(group).length);
  groupsNote.hidden = missing.length !== 1;
  groupsNote.textContent = missing.length === 1 ? strings.otherGroup(missing[0]) : '';
}

// ---- Two groups of repositories, compared as if each was one repository. While both have a member, the list
// of versions belongs to one of the members, and picking there changes what this member takes part with.

const membersOf = (group) => state.repos.filter(({ id }) => state.groups.get(id)?.group === group);
const isComparingGroups = () => [1, 2].every((group) => membersOf(group).length);
const onScreen = () => (isComparingGroups() ? state.repos.filter(({ id }) => state.groups.has(id)) : [state.repo]);
const selectionIn = (repo) => [state.groups.get(repo.id)?.sha ?? LATEST];
const isOpen = (repo) => repo === state.repo && (known.has(repo.id) || asking.has(repo.id));
const listedInsteadOf = (repo) => (isComparingGroups() && !state.groups.has(repo.id) ? membersOf(2)[0] : repo);

// The open repository joins with the version that is chosen in its list.
function toggleGroup(repo, group) {
  const { group: previous, sha = LATEST } = state.groups.get(repo.id) ?? {};
  const isChosen = repo === state.repo && state.selected.length === 1;
  if (previous === group) state.groups.delete(repo.id);
  else state.groups.set(repo.id, { group, sha: isChosen ? state.selected[0] : sha });
  const listed = listedInsteadOf(state.repo);
  goTo(listed, isComparingGroups() ? selectionIn(listed) : state.selected, 'pushState');
}

// A repository from outside the groups ends their comparison.
function pickRepo(repo) {
  if (isOpen(repo)) return;
  if (isComparingGroups() && !state.groups.has(repo.id)) state.groups.clear();
  goTo(repo, selectionIn(repo), 'pushState');
}

// Shows a repository, or the comparison of groups that it belongs to. A comparison that is on the screen stays there
// when another member opens its list.
function goTo(repo, selected, method) {
  const isNew = !isOpen(repo);
  state.repo = repo;
  state.selected = selected;
  state.gone.clear();
  if (isNew) {
    cancel('sizes');
    sizesNote.hidden = true;
    document.title = `${visible(repo.name)} · git-visualisations`;
    versionList.setVersions([]);
    if (!isComparingGroups()) {
      forget(repo.id);
      showMessage(strings.loading);
    }
  }
  for (const { id } of onScreen()) if (known.has(id)) settle(id);
  markRepos();
  writeAddress(method);
  if (isNew && known.has(repo.id)) showVersions({ reveal: true });
  else versionList.setSelected(selectedShas());
  markVersions('picked', 'pointed');
  showRefreshStatus();
  showFiles();
  versionsOf(repo.id).then(() => { if (repo === state.repo) refreshAll(); }, (error) => onError(error, () => {}));
}

// ---- Versions

const known = new Map(); // repo id -> { versions, latest, refreshedAt, shas }, what the server told last
const asking = new Map(); // repo id -> a promise, until the versions come

const versionsOf = (id) => (known.has(id) ? Promise.resolve() : asking.get(id) ?? askForVersions(id));

// Only the newest answer counts, and who asked before waits for it, too.
function askForVersions(id) {
  const answer = api.versions(id).then((data) => ({ data }), (error) => ({ error })).then(({ data, error }) => {
    if (asking.get(id) !== answer) {
      if (asking.has(id) || known.has(id)) return asking.get(id);
      throw new DOMException('Nobody needs it any more', 'AbortError');
    }
    asking.delete(id);
    if (data) versionsCame(id, data);
    markRepos();
    if (error) throw error;
    return null;
  });
  asking.set(id, answer);
  markRepos();
  return answer;
}

function forget(id) {
  known.delete(id);
  asking.delete(id);
}

function versionsCame(id, { versions, defaultSha, refreshedAt }) {
  const before = known.get(id);
  const latest = versions.some(({ sha }) => sha === defaultSha) ? defaultSha : versions[0]?.sha ?? null;
  const isListed = id === state.repo.id;
  // A comparison of two versions stays with them.
  if (isListed && before?.latest && state.selected.length > 1) state.selected = selectedShas();
  known.set(id, { versions, latest, refreshedAt, shas: versions.map(({ sha }) => sha).join() });
  settle(id);
  writeAddress('replaceState');
  if (isListed) {
    showVersions({ reveal: !before?.versions.length });
    showRefreshStatus();
  }
}

// What was chosen by sha, once the versions are known: the newest one becomes LATEST, and so does one that is gone.
function settle(id) {
  const { versions, latest } = known.get(id);
  const shas = new Set(versions.map(({ sha }) => sha));
  const settled = (chosen) => {
    const present = chosen.filter((sha) => sha === LATEST || shas.has(sha));
    if (present.length < chosen.length) state.gone.add(id);
    return present.length ? [...new Set(present.map((sha) => (sha === latest ? LATEST : sha)))] : [LATEST];
  };
  const member = state.groups.get(id);
  if (member) [member.sha] = settled([member.sha]);
  if (id === state.repo.id) state.selected = settled(state.selected);
}

const selectedShas = () => state.selected.map((sha) => (sha === LATEST ? known.get(state.repo.id)?.latest ?? sha : sha));

function showVersions(options) {
  versionList.setVersions(known.get(state.repo.id).versions);
  versionList.setSelected(selectedShas(), options);
  loadHistory(state.repo.id);
  loadSizes();
}

function select(shas, method = 'pushState') {
  const { latest } = known.get(state.repo.id);
  const chosen = isComparingGroups() ? shas.slice(-1) : shas;
  if (isShown() && chosen.join() === selectedShas().join()) return;
  state.selected = chosen.map((sha) => (sha === latest ? LATEST : sha));
  if (state.groups.has(state.repo.id) && chosen.length === 1) [state.groups.get(state.repo.id).sha] = state.selected;
  state.gone.clear();
  versionList.setSelected(chosen);
  writeAddress(method);
  showFiles();
}

// ---- Which commits changed which files

const histories = new Map(); // repo id -> { shas, history, isComing, answer }, the history is null until it comes
const marked = { picked: new Set(), pointed: [] }; // paths of files whose commits stand out in the list of versions
let areLocked = false; // whether nothing changes which files are picked

// Only a history that goes as far as this commit: new commits come before the history that tells about them.
function historyOf(id, sha) {
  const history = histories.get(id)?.history;
  return history?.knows(sha) ? history : null;
}

// `kinds` are 'picked' and 'pointed'.
function markVersions(...kinds) {
  const history = histories.get(state.repo?.id)?.history;
  for (const kind of kinds) versionList.mark(kind, history?.commitsOf(marked[kind]) ?? new Set());
}

// A click on a version shows it and picks the files that it changed; with Ctrl it only puts them back. Until the history
// has come, colours tell that there is nothing to put back.
async function pickFilesOf(sha, isAdding) {
  const { id } = state.repo;
  if (areLocked) return;
  const place = view.placeOfPicked();
  const isHere = () => view.placeOfPicked() === place;
  if (isAdding && !historyOf(id, sha)) {
    // After new commits another history is on its way, and the answer that was waited for does not count.
    do await loadHistory(id); while (isHere() && !historyOf(id, sha) && histories.get(id)?.isComing);
  }
  const paths = isHere() ? historyOf(id, sha)?.pathsOf(sha) : null;
  if (paths) view.pick(paths, isAdding);
}

// Whether the chosen versions are on the screen or on their way, or a repository has none. Otherwise there is an error in
// place of files, or a remark about a version that is gone, and choosing the same ones again takes it away.
const isShown = () => shownKey !== null && !goneOnScreen().length;

// The only version that is shown, when all its files are picked already or cannot be: a click on it changes nothing.
function showIdle() {
  const [sha, ...others] = state.repo ? selectedShas() : [];
  const isIdle = sha !== undefined && !others.length && isShown()
    && (areLocked || historyOf(state.repo.id, sha)?.pathsOf(sha).isSubsetOf(marked.picked));
  versionList.setIdle(isIdle ? sha : null, areLocked);
}

// Asks again only when there are other commits, or when the last answer was an error. Until the new history comes, or
// when it does not, the previous one is used.
function loadHistory(id) {
  const { shas } = known.get(id);
  const last = histories.get(id);
  if (last?.shas === shas) return last.answer;
  const entry = { shas, history: last?.history ?? null, isComing: true };
  histories.set(id, entry);
  entry.answer = readHistory(id, entry);
  return entry.answer;
}

async function readHistory(id, entry) {
  let failure = null;
  try {
    entry.history = createHistory(await api.history(id));
  } catch (error) {
    failure = error;
    entry.shas = null;
  }
  entry.isComing = false;
  if (histories.get(id) !== entry) return;
  if (failure) onError(failure, () => {}); // only an addition: files are shown without it
  if (!state.repo) return;
  view.historyChanged();
  markVersions('picked', 'pointed');
  showIdle();
  versionList.pointAgain();
}

// The bars of versions. In a clone without file contents, opening a version brings its files, and then the
// server knows its size, too.
let withoutSize = new Set(); // shas, as of the last answer
let opened = new Set(); // shas of versions whose files all came with sizes since the last question

async function loadSizes() {
  const { id } = state.repo;
  opened = new Set();
  try {
    const { sizes } = await newest('sizes', (signal) => api.sizes(id, signal));
    versionList.setSizes(sizes);
    withoutSize = new Set(sizes.filter(({ size }) => size === null).map(({ sha }) => sha));
    sizesNote.hidden = !withoutSize.size;
    sizesNote.textContent = withoutSize.size ? strings.unknownVersions(withoutSize.size, sizes.length) : '';
    loadMissingSizes();
  } catch (error) {
    onError(error, (text) => {
      sizesNote.hidden = false;
      sizesNote.textContent = strings.noSizes(text);
    });
  }
}

function loadMissingSizes() {
  if ([...opened].some((sha) => withoutSize.has(sha))) loadSizes();
}

// ---- Refreshing

const refreshStarted = new Map(); // repo id -> time
const refreshing = new Set(); // repo ids
const refreshFailed = new Set(); // repo ids

function showRefreshStatus() {
  const repos = onScreen();
  const failed = repos.filter(({ id }) => refreshFailed.has(id)).map(({ name }) => visible(name));
  const { versions = [], refreshedAt = null } = known.get(state.repo.id) ?? {};
  const failure = isComparingGroups() ? `${strings.refreshFailed}: ${failed.join(', ')}` : strings.refreshFailed;
  const time = refreshedAt !== null ? strings.refreshedAt(new Date(refreshedAt))
    : versions.length || failed.length ? strings.neverRefreshed : '';
  refreshRow.hidden = false;
  refreshButton.setAttribute('aria-disabled', String(repos.every(({ id }) => refreshing.has(id))));
  refreshStatus.textContent = repos.some(({ id }) => refreshing.has(id)) ? strings.refreshing
    : [failed.length ? failure : '', time].filter(Boolean).join(', ');
}

// Every repository that is on the screen.
function refreshAll(options) {
  if (state.repo) for (const { id } of onScreen()) refresh(id, options);
}

async function refresh(id, { asked = false } = {}) {
  if (refreshing.has(id)) return;
  if (!asked && Date.now() - (refreshStarted.get(id) ?? -Infinity) < REFRESH_INTERVAL) return;

  refreshStarted.set(id, Date.now());
  refreshing.add(id);
  showRefreshStatus();
  const failure = await api.refresh(id).then(() => null, (error) => error);
  refreshing.delete(id);
  refreshFailed.delete(id);
  if (!state.repo) return;
  if (failure?.status === 401) {
    askForPassword();
    return;
  }
  if (failure) refreshFailed.add(id);
  if (!onScreen().some((repo) => repo.id === id)) {
    if (!failure) forget(id); // asked for again when it is needed
    return;
  }
  showRefreshStatus();
  if (!failure) {
    try {
      await askForVersions(id);
    } catch (error) {
      onError(error, () => refreshFailed.add(id));
      if (!state.repo) return;
      showRefreshStatus();
    }
  }
  // Without the remote the local data still work, so what is missing is asked for anyway.
  if (known.has(id)) loadHistory(id);
  showFiles();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshAll();
});

// ---- Files of the selected versions

// The most popular extensions in these repositories together, null when they cannot be read. Asked for once, so that
// colours keep their meaning until other repositories are chosen or the page is reloaded.
const rankings = new Map(); // ids -> a promise of extensions

function rankingOf(repos) {
  const ids = [...new Set(repos.map(({ id }) => id))].toSorted();
  const key = ids.join();
  if (!rankings.has(key)) {
    rankings.set(key, api.extensions(ids).then(({ extensions }) => extensions, () => {
      rankings.delete(key); // files are shown without them, and they are asked for again
      return null;
    }));
  }
  return rankings.get(key);
}

let shownKey = null; // of what is on the screen or on its way, null when choosing it again would try again
let lacking = 0; // how much is missing there, sizes of files and the extensions, so that it should be asked for again
let complete = new Map(); // `${repo id} ${sha}` -> the answer with all sizes, of what is on the screen
let retries = 0;

// A text in place of files. `key` is for one that stays when the same versions are chosen again.
function showMessage(text, key = null) {
  cancel('files');
  shownKey = key;
  view.showMessage(text);
  showIdle();
}

const about = (repo, text) => (isComparingGroups() ? strings.about([visible(repo.name)], text) : text);

const goneOnScreen = () => onScreen().filter(({ id }) => state.gone.has(id));

function showNotice() {
  const repos = goneOnScreen().map(({ name }) => visible(name));
  view.setNotice(!repos.length ? '' : isComparingGroups() ? strings.about(repos, strings.versionGone) : strings.versionGone);
}

// What is to be shown: [{ group, repo, sha }], from group 1. Two versions of one repository are compared as
// two groups of one member. A sha is null when the versions of the repository are not known, or when it has none.
function wantedSides() {
  if (isComparingGroups()) {
    return [1, 2].flatMap((group) => membersOf(group).map((repo) => {
      const { sha } = state.groups.get(repo.id);
      return { group, repo, sha: sha === LATEST ? known.get(repo.id)?.latest ?? null : sha };
    }));
  }
  // The list goes from the newest, with every child before its parents.
  const shas = selectedShas();
  const [newer, older] = known.get(state.repo.id)?.versions.filter(({ sha }) => shas.includes(sha)) ?? [];
  const side = (group, version) => ({ group, repo: state.repo, sha: version?.sha ?? null });
  return older ? [side(1, older), side(2, newer)] : [side(1, newer)];
}

async function showFiles() {
  showNotice();
  view.setPlace(isComparingGroups() ? 'groups' : state.repo.id);
  const sides = wantedSides();
  const unknown = sides.filter(({ repo }) => !known.has(repo.id));
  const empty = sides.find(({ repo, sha }) => sha === null && known.has(repo.id));
  const key = sides.map(({ group, repo, sha }) => [group, repo.id, sha].join(':')).join();
  if (empty) {
    showMessage(about(empty.repo, strings.noVersions), key);
    return;
  }
  const isRetry = key === shownKey; // goes on without a word, as the files are on the screen
  shownKey = unknown.length ? null : key;
  showIdle();
  if (isRetry && !lacking) return;
  if (!isRetry) {
    retries = 0;
    view.showLoading();
  }
  const lackingBefore = lacking;
  lacking = 0;

  // A comparison of groups shows how far it is: the versions, the files and the history of every member.
  let done = sides.length - unknown.length;
  const showProgress = () => { if (isComparingGroups() && !isRetry) view.showProgress(done, 3 * sides.length); };
  showProgress();
  try {
    await newest('files', async (signal) => {
      const step = async (repo, work) => {
        const result = await work.catch((error) => {
          signal.throwIfAborted();
          throw Object.assign(error, { repo });
        });
        signal.throwIfAborted();
        done += 1;
        showProgress();
        return result;
      };
      if (unknown.length) {
        await Promise.all(unknown.map(({ repo }) => step(repo, versionsOf(repo.id))));
        showFiles();
        return;
      }

      const past = Promise.allSettled(sides.map(({ repo }) => step(repo, loadHistory(repo.id))));
      const nameOf = ({ repo, sha }) => `${repo.id} ${sha}`;
      const filesOf = async (side) => complete.get(nameOf(side)) ?? api.files(side.repo.id, side.sha, signal);
      const lists = Promise.all(sides.map((side) => step(side.repo, filesOf(side))));
      const [answers, extensions] = await Promise.all([lists, rankingOf(sides.map(({ repo }) => repo))]);
      signal.throwIfAborted();
      const lackingIn = answers.map(({ files }) => files.filter(({ size }) => size === null).length);
      complete = new Map(sides.flatMap((side, index) => (lackingIn[index] ? [] : [[nameOf(side), answers[index]]])));
      lacking = lackingIn.reduce((sum, count) => sum + count, extensions ? 0 : 1);
      // The files of a version are always the same, only what was missing may come.
      if (!isRetry || lacking !== lackingBefore) {
        colors.setExtensions(extensions ?? []);
        view.setExtensions(extensions ?? []);
        view.show(sides.map(({ group, repo, sha }, index) => {
          const { versions, latest } = known.get(repo.id);
          return { group, repo, version: versions.find((version) => version.sha === sha), isNewest: sha === latest, files: answers[index].files };
        }));
      }

      if (lacking) retryLater();
      else {
        for (const { repo, sha } of sides) if (repo === state.repo) opened.add(sha);
        loadMissingSizes();
      }
      await past;
    });
  } catch (error) {
    onError(error, (text) => {
      if (isRetry) {
        lacking = lackingBefore;
        retryLater();
      } else showMessage(about(error.repo, text));
    });
  }
}

// Sizes may be missing because the server is still fetching them or is offline: they are asked for again, first
// a few times after a while, later with every refresh. So are the extensions after an error.
function retryLater() {
  retries += 1;
  if (retries <= RETRIES) retryTimer = setTimeout(showFiles, RETRY_INTERVAL);
}

// ---- Start and password

function askForPassword() {
  cancel('files', 'sizes');
  shownKey = null;
  state.repo = null;
  for (const memory of [known, asking, histories, complete, refreshStarted, refreshFailed]) memory.clear();
  repoBox.replaceChildren();
  groupsNote.hidden = true;
  refreshRow.hidden = true;
  sizesNote.hidden = true;
  versionList.setVersions([]);
  view.showLogin(async (password) => {
    try {
      await api.login(password);
    } catch (error) {
      return errorText(error.code);
    }
    return await start() ? null : strings.noSession;
  });
}

// Returns false when there is no session.
async function start() {
  try {
    state.repos = (await api.repos()).repos;
  } catch (error) {
    onError(error, view.showMessage);
    return error.status !== 401;
  }
  showRepos();
  if (!state.repos.length) {
    view.showMessage(strings.noRepos);
    return true;
  }
  openAddress();
  return true;
}

addEventListener('hashchange', () => { if (state.repo) openAddress(); });

function openAddress() {
  const address = readAddress();
  state.groups = address.groups;
  const repo = listedInsteadOf(address.repo);
  goTo(repo, isComparingGroups() ? selectionIn(repo) : address.selected, 'replaceState');
}

start();
