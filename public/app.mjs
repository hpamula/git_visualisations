// State and behaviour: which repository and versions are shown, when data is loaded and refreshed.
/* global theme */
import { api, ApiError } from './api.mjs';
import { createColors } from './colors.mjs';
import { button, choice, el, visible } from './dom.mjs';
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
};

// ---- Panel

const repoBox = el('div', { class: 'repos', role: 'group', 'aria-label': strings.repos });
const refreshButton = button(strings.refresh, () => refresh({ asked: true }));
const refreshStatus = el('span', { role: 'status' });
const refreshRow = el('div', { class: 'refresh', hidden: '' }, refreshButton, refreshStatus);
const sizesNote = el('div', { class: 'note', hidden: '' });
const versionList = createVersionList(
  (sha, join) => select(pick(state.selected, sha, join)),
  (version) => {
    const paths = version && changes ? changes.pathsOf(version.sha) : null;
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
  repoBox, refreshRow, versionList.element, sizesNote, colors.body, shortcuts.body,
  el('div', { class: 'settings' }, themes.element, shortcuts.toggle, colors.toggle));

const view = createView(document.getElementById('view'), {
  onDisplay: versionList.setDisplay,
  onPoint: versionList.pointAtNone,
  onFiles(paths) {
    filesOfInterest = paths;
    markVersions();
  },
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

function readAddress() {
  const parameters = new URLSearchParams(location.hash.slice(1));
  const selected = (parameters.get('v') ?? '').split(',')
    .filter((sha) => sha === LATEST || /^[0-9a-f]{40}$/.test(sha));
  return {
    repo: state.repos.find((repo) => repo.id === parameters.get('repo')) ?? state.repos[0],
    selected: selected.length ? [...new Set(selected)].slice(0, 2) : [LATEST],
  };
}

function writeAddress(method) {
  const names = state.selected.map((sha) => (sha === state.latest ? LATEST : sha));
  let hash = `#repo=${encodeURIComponent(state.repo.id)}`;
  if (names.length && names.join() !== LATEST) hash += `&v=${names.join()}`;
  if (hash !== location.hash) history[method](null, '', hash);
}

// ---- Repositories and versions

function showRepos() {
  repoBox.replaceChildren(...state.repos.map((repo) => button(visible(repo.name), () => {
    if (repo !== state.repo || !state.latest) openRepo(repo, [LATEST], 'pushState');
  }, { 'aria-pressed': String(repo === state.repo) })));
}

function markRepo() {
  state.repos.forEach((repo, index) => {
    repoBox.children[index].setAttribute('aria-pressed', String(repo === state.repo));
  });
}

async function openRepo(repo, selected, method = 'replaceState') {
  cancel('versions', 'files', 'sizes', 'history');
  Object.assign(state, { repo, versions: [], latest: null, selected, refreshedAt: null, notice: '' });
  document.title = `${visible(repo.name)} · git-visualisations`;
  markRepo();
  writeAddress(method);
  versionList.setVersions([]);
  sizesNote.hidden = true;
  showRefreshStatus();
  shownKey = null;
  changesOf = null;
  setChanges(null);
  view.setRepo(repo.id);
  view.showMessage(strings.loading);
  if (await loadVersions()) refresh();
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

function applyVersions(data) {
  const reveal = !state.versions.length;
  const before = state.selected.join();
  const known = new Set(data.versions.map((version) => version.sha));
  const latest = known.has(data.defaultSha) ? data.defaultSha : data.versions[0]?.sha ?? null;

  // Whoever is looking at the newest version moves on to the new newest one.
  const following = state.selected.length === 1 && state.selected[0] === state.latest;
  const wanted = following ? [LATEST] : state.selected;
  const present = [...new Set(wanted.map((sha) => (sha === LATEST ? latest : sha)))].filter((sha) => known.has(sha));

  state.versions = data.versions;
  state.latest = latest;
  state.selected = present.length || !latest ? present : [latest];
  if (wanted.some((sha) => sha !== LATEST && !known.has(sha))) state.notice = strings.versionGone;
  else if (state.selected.join() !== before) state.notice = '';
  state.refreshedAt = data.refreshedAt;

  versionList.setVersions(state.versions);
  versionList.setSelected(state.selected, { reveal });
  loadChanges();
  showRefreshStatus();
  writeAddress('replaceState');
  showFiles();
}

// Which commits changed which files. Asked for again only when there are other commits.
let changes = null;
let changesOf = null; // the versions it was asked for
let filesOfInterest = [];

const markVersions = () => versionList.mark(changes && filesOfInterest.length ? changes.commitsOf(filesOfInterest) : null);

function setChanges(next) {
  changes = next;
  view.setHistory(changes);
  markVersions();
}

async function loadChanges() {
  const { id } = state.repo;
  const key = [id, ...state.versions.map(({ sha }) => sha)].join();
  if (key === changesOf) return;
  changesOf = key;
  try {
    setChanges(createHistory(await newest('history', (signal) => api.history(id, signal))));
  } catch (error) {
    if (changesOf === key) changesOf = null;
    onError(error, () => {});
  }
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

async function refresh({ asked = false } = {}) {
  const { repo } = state;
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
  if (state.repo?.id !== repo.id) return;

  if (failure?.status === 401) {
    askForPassword();
    return;
  }
  showRefreshStatus();
  // Without the remote the local data still work, so a list that is missing is asked for anyway.
  if (!failure || !state.versions.length) await loadVersions();
  else if (shownKey === null) showFiles();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refresh();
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

async function showFiles() {
  const { repo } = state;
  view.setNotice(state.notice);
  // The list goes from the newest, with every child before its parents.
  const [newer, older] = state.versions.filter((version) => state.selected.includes(version.sha));
  if (!newer) {
    cancel('files');
    shownKey = null;
    view.showMessage(strings.noVersions);
    return;
  }

  const key = [repo.id, newer.sha, older?.sha].join();
  if (key === shownKey) return;
  if (key !== askedKey) retries = 0;
  askedKey = key;
  shownKey = key;
  view.showLoading();
  try {
    const files = await newest('files', async (signal) => {
      const [data] = await Promise.all([
        older ? api.compare(repo.id, older.sha, newer.sha, signal) : api.files(repo.id, newer.sha, signal),
        loadExtensions(),
      ]);
      signal.throwIfAborted();
      return data.files;
    });
    if (older) view.showComparison(repo.id, older, newer, files);
    else view.showVersion(repo.id, newer, files);
    // Sizes may be missing because the server is still fetching them or is offline: ask again, first
    // a few times after a while, later with every refresh.
    const incomplete = files.some((file) => (older
      ? (file.status !== 'added' && file.fromSize === null) || (file.status !== 'removed' && file.toSize === null)
      : file.size === null));
    if (incomplete) {
      shownKey = null;
      retries += 1;
      if (retries <= RETRIES) retryTimer = setTimeout(showFiles, RETRY_INTERVAL);
    } else {
      opened.add(newer.sha);
      if (older) opened.add(older.sha);
      loadMissingSizes();
    }
  } catch (error) {
    if (error.name !== 'AbortError') shownKey = null;
    onError(error, view.showMessage);
  }
}

// ---- Start and password

function askForPassword() {
  cancel('versions', 'files', 'sizes', 'history');
  refreshStarted.clear();
  refreshFailed.clear();
  state.repo = null;
  repoBox.replaceChildren();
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
  const { repo, selected } = readAddress();
  await openRepo(repo, selected);
  return true;
}

addEventListener('hashchange', () => {
  if (!state.repo) return;
  const { repo, selected } = readAddress();
  if (repo !== state.repo || !state.latest) openRepo(repo, selected);
  else {
    state.selected = selected;
    state.notice = '';
    applyVersions({ versions: state.versions, defaultSha: state.latest, refreshedAt: state.refreshedAt });
  }
});

start();
