// The main view: a header, and the list of files in one of two views, in one of two scales.
import { choice, el, visible, visiblePath } from './dom.mjs';
import { EXTENSION_COLORS } from './extensions.mjs';
import { createRows, createRuler, indentOf, nameOf, ROW } from './rows.mjs';
import { largest, parts, scales, unit } from './scale.mjs';
import { formatDate, sizeText, strings } from './strings.mjs';
import { shortSha } from './versions.mjs';

// A switch in the header whose choice is remembered in localStorage; the first option is the default.
function rememberedChoice(name, caption, options, onPick) {
  const key = `git-visualisations.${name}`;
  let [picked] = Object.keys(options);
  try {
    const saved = localStorage.getItem(key);
    if (Object.hasOwn(options, saved)) picked = saved;
  } catch { /* no storage: default */ }
  const { element, set } = choice(caption, Object.entries(options), (value) => {
    picked = value;
    set(picked);
    try {
      localStorage.setItem(key, picked);
    } catch { /* works without storage, only not remembered */ }
    onPick();
  });
  element.prepend(el('span', {}, `${caption}:`));
  set(picked);
  return { element, value: () => picked };
}

export function createView(element) {
  let shown = null; // { files, comparison } on the screen
  let files = []; // those of them that are in the list
  let rows = []; // their elements
  let bars = []; // { indent, value } of each, in the view of bars
  let pointed = -1; // index of the file whose name is in the header
  let extensions = [];
  let scope = 'changes';
  let place = null; // what the scroll position belongs to
  let notice = '';
  let loading = false;

  const what = el('div', { class: 'what' });
  const status = el('span', { class: 'status', role: 'status' });
  const scopeChoice = choice(strings.scope, Object.entries(strings.scopes), (value) => {
    scope = value;
    showFiles();
    toTop();
  });
  const viewChoice = rememberedChoice('view', strings.view, strings.views, () => {
    const row = list.scrollTop / ROW[list.dataset.view];
    showFiles();
    list.scrollTop = row * ROW[list.dataset.view]; // the same files stay in sight
  });
  const scaleChoice = rememberedChoice('scale', strings.scale, strings.scales, () => showFiles());
  const options = el('div', { class: 'options' }, scopeChoice.element, viewChoice.element, scaleChoice.element);
  const facts = el('div', { class: 'facts' });
  const largestText = el('span');
  const empty = el('span');
  const legend = el('div', { class: 'legend' });
  const pointedName = el('div');
  const longestName = el('div', { class: 'longest' });
  const pointedLine = el('div', { class: 'pointed mono' }, pointedName, longestName);
  const header = el('header', {}, el('div', { class: 'title' }, what, status, options), facts, pointedLine);
  const list = el('div', { class: 'files', tabindex: '0' });

  const nameAndSize = (file) => [...nameOf(file), el('span', { class: 'size' }, sizeText(file))];

  // Shows the name of a file in the header and marks its bar; -1 for none.
  function point(index) {
    if (index === pointed) return;
    rows[pointed]?.setAttribute('aria-selected', 'false');
    rows[pointed]?.removeAttribute('id');
    pointed = index;
    pointedName.replaceChildren(...(index < 0 ? [] : nameAndSize(files[index])));
    list.removeAttribute('aria-activedescendant');
    if (index < 0) return;
    rows[index].setAttribute('aria-selected', 'true');
    rows[index].id = 'pointed';
    list.setAttribute('aria-activedescendant', 'pointed');
  }

  function toTop() {
    list.scrollTo(0, 0);
    point(-1);
  }

  const fit = () => list.style.setProperty('--unit', `${unit(bars, list.clientWidth)}px`);
  new ResizeObserver(fit).observe(list);

  function showFiles() {
    const { files: all, comparison } = shown;
    const view = viewChoice.value();
    const before = files[pointed]?.path;
    point(-1);
    files = comparison && scope === 'changes' ? all.filter((file) => file.status !== 'same') : all;
    const max = largest(files);
    const value = (size) => scales[scaleChoice.value()](size, max);
    scopeChoice.set(scope);
    largestText.textContent = max === null ? '' : strings.largest(max);
    empty.textContent = files.length ? '' : all.length ? strings.noChanges : strings.noFiles;

    list.className = `files ${view}`;
    list.dataset.view = view;
    const ruler = createRuler(getComputedStyle(list).font);
    const created = createRows(view, files, { extensions, value, ruler });
    rows = created.rows;
    list.replaceChildren(...created.groups);

    pointedLine.hidden = view !== 'bars';
    if (view !== 'bars') {
      bars = [];
      list.removeAttribute('role');
      list.removeAttribute('aria-label');
      return;
    }
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', strings.fileList);
    bars = files.map((file) => ({ indent: indentOf(file), value: value(parts(file)?.at(-1).to ?? 0) }));
    fit();
    let longest = null;
    let room = -1;
    for (const file of files) {
      const width = ruler.width(visiblePath(file.path) + sizeText(file));
      if (width > room) [longest, room] = [file, width];
    }
    longestName.replaceChildren(...(longest ? nameAndSize(longest) : []));
    if (before !== undefined) point(files.findIndex((file) => file.path === before));
  }

  // ---- Pointing at a bar. When keys scroll the list, the bars move under a resting pointer, and the
  // browser reports that too; until the pointer itself moves, it does not count.

  let byKeys = false;
  const pointAt = (event) => { if (list.dataset.view === 'bars') point(rows.indexOf(event.target.closest('.file'))); };
  list.addEventListener('pointerover', (event) => { if (!byKeys) pointAt(event); });
  list.addEventListener('pointermove', (event) => {
    if (byKeys) pointAt(event);
    byKeys = false;
  });
  list.addEventListener('wheel', () => { byKeys = false; }, { passive: true });
  // A lifted finger also leaves; the name it asked for stays.
  list.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch' && !byKeys) point(-1); });

  list.addEventListener('keydown', (event) => {
    if (list.dataset.view !== 'bars' || !files.length || event.ctrlKey || event.altKey || event.metaKey) return;
    const page = Math.max(1, Math.floor(list.clientHeight / ROW.bars) - 1);
    const steps = {
      ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -files.length, End: files.length,
    };
    if (!Object.hasOwn(steps, event.key)) return;
    event.preventDefault();
    byKeys = true;
    const isJump = event.key === 'Home' || event.key === 'End';
    const first = Math.ceil(list.scrollTop / ROW.bars); // the first arrow points at the top of what is seen
    const target = pointed < 0 && !isJump ? first : pointed + steps[event.key];
    const index = Math.min(Math.max(target, 0), files.length - 1);
    point(index);
    const top = index * ROW.bars;
    list.scrollTop = Math.min(top, Math.max(list.scrollTop, top + ROW.bars - list.clientHeight));
  });

  function show(allFiles, comparison, nextPlace, title, details) {
    layout();
    loading = false;
    status.textContent = notice;
    shown = { files: allFiles, comparison };
    what.className = comparison ? 'what pair' : 'what';
    what.replaceChildren(...title);
    facts.replaceChildren(...details, largestText, empty, legend);
    options.hidden = false;
    scopeChoice.element.hidden = !comparison;
    showFiles();
    if (place !== nextPlace) toTop();
    place = nextPlace;
  }

  const layout = () => { if (!list.isConnected) element.replaceChildren(header, list); };

  return {
    // The most popular extensions, from the first. Comes before the first list of files.
    setExtensions(ranked) {
      extensions = ranked;
      const item = (color, text) => el('span', {}, el('span', { class: `part ${color}` }), text);
      legend.replaceChildren(...(ranked.length ? [
        ...ranked.map((extension, index) => item(EXTENSION_COLORS[index], visible(strings.extension(extension)))),
        item('muted', strings.otherExtensions),
      ] : []));
    },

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
      pointedLine.hidden = true;
      point(-1);
      files = [];
      rows = [];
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
