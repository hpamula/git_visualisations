// The main view: a header, and one row per file: its name inside a bar as long as the file is large.
import { choice, el, visible, visiblePath } from './dom.mjs';
import { largest, parts, scales } from './scale.mjs';
import { formatDate, strings } from './strings.mjs';
import { shortSha } from './versions.mjs';

const MARGIN = 6; // px from the left edge to a name
const INDENT = 16; // px per directory level
const ROW = 24; // px from one row to the next, as in style.css
const GROUP = 100; // rows
const SCALE_KEY = 'git-visualisations.scale'; // in localStorage

const depthOf = (file) => file.path.split('/').length - 1;
const nameStart = (file) => MARGIN + depthOf(file) * INDENT;

const isAscii = (text) => /^[ -~]*$/.test(text);

// Names written from right to left must not change places with each other, so each one stands apart.
const directories = (path) => (isAscii(path) ? [path]
  : path.split('/').slice(0, -1).flatMap((name) => [el('span', { class: 'segment' }, name), '/']));

// The parts of the bar stand side by side; the name lies over them.
function fileRow(file, length) {
  const segments = parts(file);
  const row = el('li', { class: 'file' });
  for (const { role, from, to } of segments ?? []) {
    const part = el('span', { class: `part ${role}` });
    part.style.setProperty('width', `${(length(to) - length(from)) * 100}%`);
    row.append(part);
  }

  const name = el('div', { class: 'name' });
  name.style.setProperty('left', `${nameStart(file)}px`);
  if (file.status) name.append(el('span', { class: `sign ${file.status}` }, strings.signs[file.status]));
  const path = visiblePath(file.path);
  const slash = path.lastIndexOf('/') + 1;
  if (slash) name.append(el('span', { class: 'directory' }, ...directories(path.slice(0, slash))));
  name.append(el('span', { class: 'base' }, path.slice(slash)));
  if (!segments) name.append(el('span', { class: 'unknown' }, strings.noContent));
  row.append(name);
  return row;
}

// Rows come in groups, and the browser skips the work for groups out of sight (content-visibility),
// so that thousands of files appear at once and still can be searched with the browser's own search.
// A skipped group has no known width, hence `longest`: the room taken by the longest name, in px.
function fileGroups(files, length, font) {
  const pen = document.createElement('canvas').getContext('2d');
  pen.font = font;
  const column = pen.measureText('0').width; // the font has a fixed width, at least for ASCII
  let longest = 0;
  for (const file of files) {
    const path = visiblePath(file.path);
    const extra = (file.status ? 2 : 0) + (parts(file) ? 0 : 2 + strings.noContent.length);
    const width = isAscii(path) ? path.length * column : pen.measureText(path).width;
    longest = Math.max(longest, Math.ceil(nameStart(file) + width + extra * column));
  }

  const groups = [];
  for (let start = 0; start < files.length; start += GROUP) {
    const rows = files.slice(start, start + GROUP);
    const group = el('ul', {}, ...rows.map((file) => fileRow(file, length)));
    group.style.setProperty('height', `${rows.length * ROW}px`);
    group.style.setProperty('--longest', `${longest}px`);
    groups.push(group);
  }
  return groups;
}

function savedScale() {
  try {
    const saved = localStorage.getItem(SCALE_KEY);
    if (Object.hasOwn(scales, saved)) return saved;
  } catch { /* no storage: default */ }
  return 'logarithmic';
}

export function createView(element) {
  let shown = null; // { files, comparison } on the screen
  let scope = 'changes';
  let scale = savedScale();
  let place = null; // what the scroll position belongs to
  let notice = '';
  let loading = false;

  const what = el('div', { class: 'what' });
  const status = el('span', { class: 'status', role: 'status' });
  const scopeChoice = choice(strings.scope, Object.entries(strings.scopes), (value) => {
    scope = value;
    showFiles();
    list.scrollTop = 0;
  });
  const scaleChoice = choice(strings.scale, Object.entries(strings.scales), (value) => {
    scale = value;
    try {
      localStorage.setItem(SCALE_KEY, scale);
    } catch { /* works without storage, only not remembered */ }
    showFiles();
  });
  scaleChoice.element.prepend(el('span', {}, `${strings.scale}:`));
  const options = el('div', { class: 'options' }, scopeChoice.element, scaleChoice.element);
  const facts = el('div', { class: 'facts' });
  const largestText = el('span');
  const empty = el('span');
  const header = el('header', {}, el('div', { class: 'title' }, what, status, options), facts);
  const list = el('div', { class: 'files', tabindex: '0' });

  function showFiles() {
    const { files: all, comparison } = shown;
    const files = comparison && scope === 'changes' ? all.filter((file) => file.status !== 'same') : all;
    const max = largest(files);
    scopeChoice.set(scope);
    scaleChoice.set(scale);
    largestText.textContent = max === null ? '' : strings.largest(max);
    empty.textContent = files.length ? '' : all.length ? strings.noChanges : strings.noFiles;
    list.replaceChildren(...fileGroups(files, (size) => scales[scale](size, max), getComputedStyle(list).font));
  }

  function show(files, comparison, nextPlace, title, details) {
    layout();
    loading = false;
    status.textContent = notice;
    shown = { files, comparison };
    what.className = comparison ? 'what pair' : 'what';
    what.replaceChildren(...title);
    facts.replaceChildren(...details, largestText, empty);
    options.hidden = false;
    scopeChoice.element.hidden = !comparison;
    showFiles();
    if (place !== nextPlace) list.scrollTo(0, 0);
    place = nextPlace;
  }

  const layout = () => { if (!list.isConnected) element.replaceChildren(header, list); };

  return {
    showVersion(repo, version, files) {
      show(files, false, repo, [visible(version.subject)], [
        el('span', { class: 'mono' }, shortSha(version.sha)),
        el('span', {}, formatDate(new Date(version.time * 1000))),
        el('span', {}, visible(version.author)),
        el('span', {}, strings.files(files.length)),
      ]);
    },

    showComparison(repo, older, newer, files) {
      const side = (version) => el('span', { class: 'side' },
        el('span', { class: 'mono' }, shortSha(version.sha)),
        el('span', { class: 'subject' }, visible(version.subject)));
      const total = (status) => files.filter((file) => file.status === status).length;
      show(files, true, `${repo} compare`, [side(older), el('span', {}, '→'), side(newer)], [
        el('span', { class: 'added' }, strings.added(total('added'))),
        el('span', { class: 'removed' }, strings.removed(total('removed'))),
        el('span', { class: 'changed' }, strings.changed(total('changed'))),
      ]);
    },

    // The files on the screen stay until the new ones arrive.
    showLoading() {
      layout();
      loading = true;
      status.textContent = strings.loading;
    },

    // A remark next to the title, for as long as it applies.
    setNotice(text) {
      notice = text;
      if (!loading && shown) status.textContent = notice;
    },

    // Only a text: loading, an error, nothing to show.
    showMessage(text) {
      layout();
      loading = false;
      shown = null;
      place = null;
      status.textContent = text;
      what.replaceChildren();
      facts.replaceChildren();
      options.hidden = true;
      list.replaceChildren();
    },

    showLogin(onSubmit) {
      if (element.querySelector('form')) return;
      const input = el('input', { type: 'password', name: 'password', autocomplete: 'current-password' });
      const message = el('span', { role: 'status' });
      const enter = el('button', { type: 'submit' }, strings.enter);
      const form = el('form', {
        class: 'login',
        novalidate: '',
        async onsubmit(event) {
          event.preventDefault();
          if (enter.disabled) return;
          enter.disabled = true;
          message.textContent = '';
          message.textContent = await onSubmit(input.value) ?? '';
          enter.disabled = false;
          input.select();
        },
      }, el('label', {}, el('span', {}, strings.password), input), enter, message);
      element.replaceChildren(form);
      input.focus();
    },
  };
}
