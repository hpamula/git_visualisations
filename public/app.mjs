// State and behaviour: which repository and versions are shown, when data is loaded and refreshed.
/* global theme */
import { api, ApiError } from './api.mjs';
import { createColors } from './colors.mjs';
import { button, choice, el, slashed, visible } from './dom.mjs';
import { createView } from './files.mjs';
import { createHistory } from './history.mjs';
import { createShortcuts } from './shortcuts.mjs';
import { errorText, strings } from './strings.mjs';
import { createVersionList, pick } from './versions.mjs';

const REFRESH_INTERVAL = 30_000; // ms, for refreshing without being asked
const RETRY_INTERVAL = 10_000; // ms, for asking again about sizes that were not there yet
const RETRIES = 3;
const LATEST = 'latest'; // stands in the address for the tip of the default branch

const state = {
  repos: [],
  repo: null,
  versions: [],
  latest: null, // sha
  selected: [], // one or two shas (LATEST until the list arrives), in the order of picking
  refreshedAt: null,
  notice: '',
  groups: new Map(), // repo id -> { group: 1 | 2, sha }, for comparing groups of repositories
};

// ---- Panel

const repoBox = el('div', { class: 'repos', role: 'group', 'aria-label': strings.repos });
const groupsNote = el('div', { class: 'note', hidden: '' });
const refreshButton = button(strings.refresh, () => refreshAll({ asked: true }));
const refreshStatus = el('span', { role: 'status' });
const refreshRow = el('div', { class: 'refresh', hidden: '' }, refreshButton, refreshStatus);
const sizesNote = el('div', { class: 'note', hidden: '' });
const versionList = createVersionList(
  (sha, join) => select(pick(state.selected, sha, join)),
  (version) => {
    const paths = version ? historyOf(state.repo.id)?.pathsOf(version.sha) ?? null : null;
    if (paths) version.details.push(strings.touchedFiles(paths.size));
    view.showVersionName(version);
    view.mark(paths);
  },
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
  onFiles(paths) {
    filesOfInterest = paths;
    markVersions();
  },
  historyOf,
});
versionList.setDisplay(view.display());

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
  const names = state.selected.map((sha) => (sha === state.latest ? LATEST : sha));
  let hash = `#repo=${encodeURIComponent(state.repo.id)}`;
  if (names.length && names.join() !== LATEST) hash += `&v=${names.join()}`;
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
    name.setAttribute('aria-pressed', String(repo === state.repo));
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
const selectionIn = (repo) => (isComparingGroups() && state.groups.has(repo.id) ? [state.groups.get(repo.id).sha] : [LATEST]);

function toggleGroup(repo, group) {
  const known = state.groups.get(repo.id);
  if (known?.group === group) state.groups.delete(repo.id);
  else state.groups.set(repo.id, { group, sha: known?.sha ?? LATEST });
  groupsChanged('pushState');
}

function groupsChanged(method) {
  if (isComparingGroups() && !state.groups.has(state.repo.id)) {
    openRepo(membersOf(2)[0], selectionIn(membersOf(2)[0]), method);
    return;
  }
  if (isComparingGroups()) {
    const [sha] = selectionIn(state.repo);
    state.selected = [sha === LATEST ? state.latest ?? LATEST : sha];
    versionList.setSelected(state.selected);
  }
  markRepos();
  writeAddress(method);
  showFiles();
  refreshAll();
}

// A repository from outside the groups ends their comparison.
function pickRepo(repo) {
  if (repo === state.repo && state.latest) return;
  if (isComparingGroups() && !state.groups.has(repo.id)) state.groups.clear();
  openRepo(repo, selectionIn(repo), 'pushState');
}

async function openRepo(repo, selected, method = 'replaceState') {
  cancel('versions', 'sizes');
  if (!isComparingGroups()) cancel('files');
  Object.assign(state, { repo, versions: [], latest: null, selected, refreshedAt: null, notice: '' });
  document.title = `${visible(repo.name)} · git-visualisations`;
  markRepos();
  writeAddress(method);
  versionList.setVersions([]);
  sizesNote.hidden = true;
  showRefreshStatus();
  markVersions();
  if (!isComparingGroups()) shownKey = null;
  if (shownKey === null) view.showMessage(strings.loading);
  if (await loadVersions()) refreshAll();
}

async function loadVersions() {
  const { id } = state.repo;
  try {
    applyVersions(await newest('versions', (signal) => api.versions(id, signal)));
    loadSizes();
    return true;
  } catch (error) {
    onError(error, (text) => {
      if (state.versions.length) refreshStatus.textContent = text;
      else view.showMessage(text);
    });
    return false;
  }
}

// What is known about every repository that was needed so far: id -> { versions, latest }.
const known = new Map();

const latestOf = ({ versions, defaultSha }) =>
  (versions.some(({ sha }) => sha === defaultSha) ? defaultSha : versions[0]?.sha ?? null);

async function loadKnown(id, signal) {
  const data = await api.versions(id, signal);
  known.set(id, { versions: data.versions, latest: latestOf(data) });
}

function applyVersions(data) {
  const reveal = !state.versions.length;
  const before = state.selected.join();
  const present = new Set(data.versions.map((version) => version.sha));
  const latest = latestOf(data);

  // Whoever is looking at the newest version moves on to the new newest one.
  const following = state.selected.length === 1 && state.selected[0] === state.latest;
  const wanted = following ? [LATEST] : state.selected;
  const chosen = [...new Set(wanted.map((sha) => (sha === LATEST ? latest : sha)))].filter((sha) => present.has(sha));

  state.versions = data.versions;
  state.latest = latest;
  state.selected = chosen.length || !latest ? chosen : [latest];
  if (wanted.some((sha) => sha !== LATEST && !present.has(sha))) state.notice = strings.versionGone;
  else if (state.selected.join() !== before) state.notice = '';
  state.refreshedAt = data.refreshedAt;
  known.set(state.repo.id, { versions: state.versions, latest });

  versionList.setVersions(state.versions);
  versionList.setSelected(state.selected, { reveal });
  loadHistory(state.repo.id);
  showRefreshStatus();
  writeAddress('replaceState');
  showFiles();
}

// Which commits changed which files. Asked for again only when there are other commits.
const histories = new Map(); // repo id -> { key, history }, the history is null until it comes
let filesOfInterest = { picked: [], pointed: [] }; // paths

function historyOf(id) {
  return histories.get(id)?.history ?? null;
}

function markVersions() {
  const history = state.repo ? historyOf(state.repo.id) : null;
  const commitsOf = (paths) => history?.commitsOf(paths) ?? new Set();
  versionList.mark({ picked: commitsOf(filesOfInterest.picked), pointed: commitsOf(filesOfInterest.pointed) });
}

async function loadHistory(id) {
  const key = known.get(id).versions.map(({ sha }) => sha).join();
  if (histories.get(id)?.key === key) return histories.get(id).loaded;
  const entry = { key, history: historyOf(id) };
  histories.set(id, entry);
  entry.loaded = api.history(id).then((data) => {
    entry.history = createHistory(data);
    if (histories.get(id) !== entry) return;
    view.historyChanged();
    markVersions();
  }).catch((error) => {
    if (histories.get(id) === entry) histories.delete(id);
    onError(error, () => {}); // only an addition: files are shown without it
  });
  return entry.loaded;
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

function select(selected) {
  const member = isComparingGroups() && state.groups.get(state.repo.id);
  if (member) {
    selected = selected.slice(-1);
    member.sha = selected[0] === state.latest ? LATEST : selected[0];
  }
  state.selected = selected;
  state.notice = '';
  versionList.setSelected(selected);
  writeAddress('pushState');
  showFiles();
}

// ---- Refreshing

const refreshStarted = new Map(); // repo id -> time
const refreshing = new Set(); // repo ids
const refreshFailed = new Set(); // repo ids

function showRefreshStatus() {
  const { id } = state.repo;
  refreshRow.hidden = false;
  const known = state.refreshedAt === null ? strings.neverRefreshed : strings.refreshedAt(new Date(state.refreshedAt));
  refreshStatus.textContent = refreshing.has(id) ? strings.refreshing
    : refreshFailed.has(id) ? `${strings.refreshFailed}, ${known}`
      : state.versions.length || state.refreshedAt ? known : '';
}

// Every repository that is on the screen.
function refreshAll(options) {
  const repos = isComparingGroups() ? state.repos.filter(({ id }) => state.groups.has(id)) : [state.repo];
  for (const repo of repos) refresh(repo, options);
}

async function refresh(repo, { asked = false } = {}) {
  if (!repo || refreshing.has(repo.id)) return;
  if (!asked && Date.now() - (refreshStarted.get(repo.id) ?? -Infinity) < REFRESH_INTERVAL) return;

  refreshStarted.set(repo.id, Date.now());
  refreshing.add(repo.id);
  showRefreshStatus();
  let failure = null;
  try {
    await api.refresh(repo.id);
  } catch (error) {
    failure = error;
  }
  refreshing.delete(repo.id);
  if (failure && failure.status !== 401) refreshFailed.add(repo.id);
  else refreshFailed.delete(repo.id);
  if (!state.repo) return;
  if (failure?.status === 401) {
    askForPassword();
    return;
  }
  if (state.repo.id !== repo.id) {
    if (failure || !isComparingGroups() || !state.groups.has(repo.id)) return;
    try {
      await loadKnown(repo.id);
    } catch (error) {
      onError(error, () => {});
      return;
    }
    if (isComparingGroups()) showFiles();
    return;
  }
  showRefreshStatus();
  // Without the remote the local data still work, so a list that is missing is asked for anyway.
  if (!failure || !state.versions.length) await loadVersions();
  else if (shownKey === null) showFiles();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshAll();
});

// ---- Files of the selected versions

let extensions = null; // a promise: asked for once, so that colours keep their meaning until the page is reloaded

function loadExtensions() {
  extensions ??= api.extensions().then((data) => {
    colors.setExtensions(data.extensions);
    view.setExtensions(data.extensions);
  }).catch(() => { extensions = null; }); // files are shown without them; the next list asks again
  return extensions;
}

let shownKey = null; // what is on the screen or on its way; null when it should be asked for again
let askedKey = null;
let retries = 0;

// What is to be shown: [{ group, repo, sha }], from group 1. Two versions of one repository are compared as
// two groups of one member. A sha is null while the versions of the repository are not known.
function wantedSides() {
  if (isComparingGroups()) {
    return [1, 2].flatMap((group) => membersOf(group).map((repo) => {
      const { sha } = state.groups.get(repo.id);
      const { versions, latest } = known.get(repo.id) ?? { versions: [], latest: null };
      return { group, repo, sha: versions.some((version) => version.sha === sha) ? sha : latest };
    }));
  }
  // The list goes from the newest, with every child before its parents.
  const [newer, older] = state.versions.filter((version) => state.selected.includes(version.sha));
  if (older) return [{ group: 1, repo: state.repo, sha: older.sha }, { group: 2, repo: state.repo, sha: newer.sha }];
  return newer ? [{ group: 1, repo: state.repo, sha: newer.sha }] : [];
}

const keyOf = (sides) => sides.map(({ group, repo, sha }) => [group, repo.id, sha].join(':')).join();

async function showFiles() {
  view.setNotice(state.notice);
  view.setPlace(isComparingGroups() ? 'groups' : state.repo.id);
  let sides = wantedSides();
  if (!sides.length) {
    cancel('files');
    shownKey = null;
    view.showMessage(strings.noVersions);
    return;
  }

  if (keyOf(sides) === shownKey) return;
  if (keyOf(sides) !== askedKey) retries = 0;
  askedKey = keyOf(sides);
  shownKey = askedKey;
  view.showLoading();

  // A comparison of groups shows how far it is: the versions, the files and the history of every member.
  const steps = isComparingGroups() ? 3 * sides.length : 0;
  let done = 0;
  try {
    await newest('files', async (signal) => {
      const step = async (work) => {
        const result = await work;
        signal.throwIfAborted();
        done += 1;
        if (steps) view.showProgress(done, steps);
        return result;
      };
      if (steps) view.showProgress(0, steps);

      await Promise.all(sides.map(({ repo }) => step(known.has(repo.id) ? null : loadKnown(repo.id, signal))));
      sides = wantedSides();
      askedKey = keyOf(sides);
      shownKey = askedKey;
      const empty = sides.find(({ sha }) => sha === null);
      if (empty) throw new ApiError(404, 'not_found');

      const past = Promise.allSettled(steps ? sides.map(({ repo }) => step(loadHistory(repo.id))) : []);
      const lists = Promise.all(sides.map(({ repo, sha }) => step(api.files(repo.id, sha, signal))));
      const [answers] = await Promise.all([lists, loadExtensions()]);
      signal.throwIfAborted();
      view.show(sides.map(({ group, repo, sha }, index) => ({
        group, repo, version: known.get(repo.id).versions.find((version) => version.sha === sha), files: answers[index].files,
      })));
      if (steps) view.showProgress(done, steps);

      // Sizes may be missing because the server is still fetching them or is offline: ask again, first
      // a few times after a while, later with every refresh.
      if (answers.some(({ files }) => files.some(({ size }) => size === null))) {
        shownKey = null;
        retries += 1;
        if (retries <= RETRIES) retryTimer = setTimeout(showFiles, RETRY_INTERVAL);
      } else {
        for (const { repo, sha } of sides) if (repo === state.repo) opened.add(sha);
        loadMissingSizes();
      }
      await past;
    });
  } catch (error) {
    if (error.name !== 'AbortError') shownKey = null;
    onError(error, view.showMessage);
  }
}

// ---- Start and password

function askForPassword() {
  cancel('versions', 'files', 'sizes');
  refreshStarted.clear();
  refreshFailed.clear();
  state.repo = null;
  known.clear();
  histories.clear();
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
  await openAddress();
  return true;
}

addEventListener('hashchange', () => {
  if (!state.repo) return;
  openAddress();
});

async function openAddress() {
  const address = readAddress();
  state.groups = address.groups;
  const isOutside = isComparingGroups() && !state.groups.has(address.repo.id);
  const repo = isOutside ? membersOf(2)[0] : address.repo;
  const selected = isComparingGroups() ? selectionIn(repo) : address.selected;
  if (repo !== state.repo || !state.latest) await openRepo(repo, selected);
  else {
    markRepos();
    state.selected = selected;
    state.notice = '';
    applyVersions({ versions: state.versions, defaultSha: state.latest, refreshedAt: state.refreshedAt });
  }
}

start();
