// The main view: a header, and one row per file with a line above and a line below its name.
import { choice, el, visible } from './dom.mjs';
import { largest, linear, logarithmic, parts } from './scale.mjs';
import { formatDate, strings } from './strings.mjs';
import { shortSha } from './versions.mjs';

const INDENT = 16; // px per directory level
const ROW = 24; // px from one row to the next, as in style.css
const GROUP = 100; // rows

function bar(segments, scale, max) {
  const element = el('div', { class: 'bar' });
  for (const { role, from, to } of segments ?? []) {
    const segment = el('span', { class: role });
    segment.style.setProperty('width', `${(scale(to, max) - scale(from, max)) * 100}%`);
    element.append(segment);
  }
  return element;
}

const depthOf = (file) => file.path.split('/').length - 1;

function fileRow(file, max) {
  const segments = parts(file);

  const name = el('div', { class: 'name' });
  name.style.setProperty('padding-left', `${depthOf(file) * INDENT}px`);
  if (file.status) name.append(el('span', { class: `sign ${file.status}` }, strings.signs[file.status]));
  const path = visible(file.path);
  const slash = path.lastIndexOf('/') + 1;
  if (slash) name.append(el('span', { class: 'directory' }, path.slice(0, slash)));
  name.append(el('span', { class: 'base' }, path.slice(slash)));
  if (!segments) name.append(el('span', { class: 'unknown' }, strings.noContent));

  return el('li', { class: 'file' }, bar(segments, logarithmic, max), name, bar(segments, linear, max));
}

// Rows come in groups, and the browser skips the work for groups out of sight (content-visibility),
// so that thousands of files appear at once and still can be searched with the browser's own search.
// A skipped group has no known width, hence `longest`: enough room for the longest name.
function fileGroups(files) {
  const max = largest(files);
  let longest = { width: 0 };
  for (const file of files) {
    const indent = depthOf(file) * INDENT;
    // In characters of the fixed-width font; those from outside Latin may take two.
    const columns = visible(file.path).replace(/[^\0-\u02ff]/g, '--').length + 4 +
      (parts(file) ? 0 : strings.noContent.length + 2);
    const width = indent + columns * 7; // roughly, only to find the longest
    if (width > longest.width) longest = { width, indent, columns };
  }

  const groups = [];
  for (let start = 0; start < files.length; start += GROUP) {
    const rows = files.slice(start, start + GROUP);
    const group = el('ul', {}, ...rows.map((file) => fileRow(file, max)));
    group.style.setProperty('height', `${rows.length * ROW}px`);
    group.style.setProperty('--longest', `calc(${longest.indent}px + ${longest.columns}ch)`);
    groups.push(group);
  }
  return groups;
}

export function createView(element) {
  const header = el('header');
  const list = el('div', { class: 'files', tabindex: '0' });
  const status = el('span', { class: 'status', role: 'status' });
  const largestText = el('span');
  const empty = el('span');
  let comparison = null; // the files of the shown comparison
  let scope = 'changes';
  let place = null; // what the scroll position belongs to

  const scopes = choice(strings.scope, Object.entries(strings.scopes), (value) => {
    scope = value;
    showComparison();
    list.scrollTop = 0;
  });

  function showFiles(files, emptyText) {
    const max = largest(files);
    largestText.textContent = max === null ? '' : strings.largest(max);
    empty.textContent = files.length ? '' : emptyText;
    list.replaceChildren(...fileGroups(files));
  }

  function showComparison() {
    scopes.set(scope);
    showFiles(scope === 'all' ? comparison : comparison.filter((file) => file.status !== 'same'),
      scope === 'all' ? strings.noFiles : strings.noChanges);
  }

  function setPlace(next) {
    if (place !== next) list.scrollTo(0, 0);
    place = next;
  }

  const layout = () => { if (!list.isConnected) element.replaceChildren(header, list); };

  // The state of loading shares the first line, so that it never pushes the files down.
  function showHeader(title, facts = []) {
    header.replaceChildren(
      el('div', { class: 'title' }, ...title, status),
      el('div', { class: 'facts' }, ...facts));
  }

  return {
    showVersion(repo, version, files, notice) {
      layout();
      status.textContent = notice;
      showHeader([el('span', { class: 'subject-full' }, visible(version.subject))], [
        el('span', { class: 'mono' }, shortSha(version.sha)),
        el('span', {}, formatDate(new Date(version.time * 1000))),
        el('span', {}, visible(version.author)),
        el('span', {}, strings.files(files.length)),
        largestText, empty,
      ]);
      showFiles(files, strings.noFiles);
      setPlace(repo);
    },

    showComparison(repo, older, newer, files, notice) {
      layout();
      status.textContent = notice;
      const side = (version) => el('span', { class: 'side' },
        el('span', { class: 'mono' }, shortSha(version.sha)), ` ${visible(version.subject)}`);
      const total = (name) => files.filter((file) => file.status === name).length;
      showHeader([side(older), el('span', {}, '→'), side(newer), scopes.element], [
        el('span', { class: 'added' }, strings.added(total('added'))),
        el('span', { class: 'removed' }, strings.removed(total('removed'))),
        el('span', { class: 'changed' }, strings.changed(total('changed'))),
        largestText, empty,
      ]);
      comparison = files;
      showComparison();
      setPlace(`${repo} compare`);
    },

    // The files on the screen stay until the new ones arrive.
    showLoading() {
      layout();
      status.textContent = strings.loading;
      if (!status.isConnected) showHeader([]);
    },

    // Only a text: loading, an error, nothing to show.
    showMessage(text) {
      layout();
      status.textContent = text;
      showHeader([]);
      list.replaceChildren();
      place = null;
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
      place = null;
      input.focus();
    },
  };
}
