// The main view: a header, and the list of files in one of two views, in one of two scales.
import { choice, el, followPresses, visible } from './dom.mjs';
import { EXTENSION_COLORS } from './extensions.mjs';
import { createRows, createRuler, indentOf, nameOf, nameText, ROW } from './rows.mjs';
import { largest, orders, parts, scales, unit } from './scale.mjs';
import { withMarks } from './marks.mjs';
import { createSelection } from './selection.mjs';
import { formatDate, sizeText, strings } from './strings.mjs';
import { shortSha } from './versions.mjs';

const HEIGHT = { default: 6, min: 2, max: 30 }; // px from one bar to the next

function recall(name) {
  try {
    return localStorage.getItem(`git-visualisations.${name}`);
  } catch {
    return null; // no storage: default
  }
}

function remember(name, value) {
  try {
    localStorage.setItem(`git-visualisations.${name}`, value);
  } catch { /* works without storage, only not remembered */ }
}

// A switch in the header whose choice is remembered; the first option is the default.
function rememberedChoice(name, caption, options, onPick) {
  const saved = recall(name);
  let picked = Object.hasOwn(options, saved) ? saved : Object.keys(options)[0];
  const { element, set } = choice(caption, Object.entries(options), (value) => {
    picked = value;
    set(picked);
    remember(name, picked);
    onPick();
  });
  element.prepend(el('span', {}, `${caption}:`));
  set(picked);
  return { element, value: () => picked };
}

// The size of a whole version: { bytes, isComplete }. `side` is the name of the field with a file's size.
function totalSize(files, side) {
  const sizes = files.map((file) => file[side]);
  return { bytes: sizes.reduce((sum, size) => sum + size, 0), isComplete: !sizes.includes(null) };
}

// `onDisplay` is told about every change of the view, the scale and the height of bars, `onPoint` when the
// pointer or a key comes to a file. `onFiles` gets the paths whose commits are of interest: of the file that
// is pointed at, or else of those picked.
export function createView(element, { onDisplay, onPoint, onFiles }) {
  let shown = null; // { files, comparison, versions } on the screen; the versions from the newest
  let history = null; // which commits changed which files, once it is known
  let isRated = false; // whether rows have the second bar, with the frequency of changes
  let touched = null; // paths changed by the version that is pointed at
  let files = []; // those of them that are in the list
  let rows = []; // their elements
  let bars = []; // { indent, value } of each, in the view of bars
  let pointed = -1; // index of the file whose name is in the header
  let version = null; // { subject, details } of the version that is pointed at; goes before the file
  let extensions = [];
  let scope = 'changes';
  let place = null; // what the scroll position belongs to
  let selectedIn = null; // the repository that the picked files are from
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
    const row = list.scrollTop / step();
    showFiles();
    list.scrollTop = row * step(); // the same files stay in sight
    onDisplay(display());
  });
  const orderChoice = rememberedChoice('order', strings.order, strings.orders, () => {
    showFiles();
    toTop();
  });
  const scaleChoice = rememberedChoice('scale', strings.scale, strings.scales, () => {
    showFiles();
    onDisplay(display());
  });
  const display = () => ({ view: viewChoice.value(), scale: scaleChoice.value(), height: ROW.bars });
  const options = el('div', { class: 'options' },
    scopeChoice.element, viewChoice.element, orderChoice.element, scaleChoice.element);
  const facts = el('div', { class: 'facts' });
  const largestText = el('span');
  const empty = el('span');
  const unknownText = el('span');
  const legend = el('div', { class: 'legend' });
  const pointedName = el('div');
  const room = el('div', { class: 'room' });
  const pointedLine = el('div', { class: 'pointed mono' }, pointedName, room);
  const header = el('header', {},
    el('div', { class: 'about' },
      el('div', { class: 'title' }, el('div', { class: 'left' }, what, status), options),
      facts),
    pointedLine);
  const list = el('div', { class: 'files', tabindex: '0' });
  const marked = withMarks(list);

  // From one row to the next, in px.
  function step() {
    const height = ROW[list.dataset.view];
    if (!isRated) return height;
    return list.dataset.view === 'bars' ? 2 * height + 2 : 2 * height;
  }

  const countsOf = (file) => shown.versions.map((sha) => history.counts(sha, file.path)).find(({ existed }) => existed)
    ?? { changed: 0, existed: 0 };
  const rateOf = (file) => {
    const { changed, existed } = countsOf(file);
    return existed ? changed / existed : 0;
  };
  const rateText = (file) => strings.rate(countsOf(file));
  const inOrder = (all) => orders[isRated || orderChoice.value() !== 'frequency' ? orderChoice.value() : 'directories'](all, rateOf);

  function setHeight(height) {
    ROW.bars = Math.min(Math.max(height, HEIGHT.min), HEIGHT.max);
    list.style.setProperty('--row', `${ROW.bars}px`);
    list.style.setProperty('--middle', `${Math.floor(ROW.bars / 2) - 1}px`);
    if (list.dataset.view) list.style.setProperty('--step', `${step()}px`);
  }
  setHeight(Number(recall('height')) || HEIGHT.default);

  function showName() {
    const file = files[pointed];
    pointedName.className = version ? 'one-line' : '';
    pointedName.replaceChildren(...(version
      ? [el('span', { class: 'subject' }, version.subject), el('span', { class: 'size' }, `  ${version.details.join('  ')}`)]
      : file ? [...nameOf(file), el('span', { class: 'size' }, `  ${sizeText(file)}${isRated ? `  ${rateText(file)}` : ''}`)] : []));
  }

  // Shows the name of a file in the header and marks its bar; -1 for none.
  function point(index) {
    if (index === pointed) return;
    rows[pointed]?.removeAttribute('id');
    pointed = index;
    showName();
    tellFiles();
    list.removeAttribute('aria-activedescendant');
    if (index < 0) return;
    rows[index].id = 'pointed';
    if (list.dataset.view === 'bars') list.setAttribute('aria-activedescendant', 'pointed');
  }

  const tellFiles = () => onFiles(pointed < 0 ? selection.paths() : [files[pointed].path]);

  // Files changed by the version that is pointed at stay as they are, all others step back.
  function showTouched() {
    const places = [];
    files.forEach((file, index) => {
      const isTouched = touched !== null && touched.has(file.path);
      rows[index].classList.toggle('touched', isTouched);
      if (isTouched) places.push(index / files.length);
    });
    list.classList.toggle('marking', touched !== null);
    marked.show(places);
  }

  // ---- Picking files with a click; they stay picked in the other view, scale and version.

  const selection = createSelection(() => {
    const hadFocus = selection.element.contains(document.activeElement);
    showSelection();
    if (hadFocus) list.focus({ preventScroll: true }); // the field is gone
  }, (path) => showInTheMiddle(files.findIndex((file) => file.path === path)));

  function showSelection() {
    files.forEach((file, index) => {
      const isPicked = selection.has(file.path);
      rows[index].classList.toggle('picked', isPicked);
      if (list.dataset.view === 'bars') rows[index].setAttribute('aria-selected', String(isPicked));
    });
    selection.show(inOrder(shown.files));
    tellFiles();
  }

  // The file may not be in the list: when it did not change, or is not in this version.
  function showInTheMiddle(index) {
    if (index < 0) return;
    list.scrollTop = (index + 0.5) * step() - list.clientHeight / 2;
    point(index);
  }

  function pick(index) {
    if (index < 0) return;
    selection.toggle(files[index].path);
    showSelection();
  }

  const { isDragged, targetOf } = followPresses(list);
  const setSpare = (height) => list.style.setProperty('padding-bottom', `${height}px`);

  list.addEventListener('click', (event) => {
    if (isDragged(event) && !getSelection().isCollapsed) return; // a part of a name was marked, to be copied
    const { scrollTop } = list;
    const index = rows.indexOf(targetOf(event).closest('.file'));
    pick(index);
    // At the end of the list, a smaller field would move the rows down under the pointer. Until the pointer
    // leaves, its room stays empty instead.
    setSpare(0);
    if (list.scrollTop < scrollTop) {
      setSpare(scrollTop - list.scrollTop);
      list.scrollTop = scrollTop;
    }
    if (index >= 0 && selection.has(files[index].path)) reveal(index); // the field may have covered it
  });

  // The same as the button in the field, so only when that is on the screen.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && selection.element.checkVisibility()) selection.dismiss();
  });

  function toTop() {
    list.scrollTo(0, 0);
    point(-1);
  }

  // The two bars have a unit each. Frequencies are always drawn in a linear scale.
  function fit() {
    list.style.setProperty('--unit', `${unit(bars, list.clientWidth)}px`);
    const rates = isRated ? files.map((file) => ({ indent: indentOf(list.dataset.view === 'bars' ? file : { path: '' }), value: rateOf(file) })) : [];
    list.style.setProperty('--rate', `${unit(rates, list.clientWidth)}px`);
  }
  new ResizeObserver(fit).observe(list);

  function showFiles() {
    const { files: all, comparison } = shown;
    const view = viewChoice.value();
    const before = files[pointed]?.path;
    point(-1);
    isRated = orderChoice.value() === 'frequency' && history !== null;
    files = inOrder(comparison && scope === 'changes' ? all.filter((file) => file.status !== 'same') : all);
    const max = largest(files);
    const value = (size) => scales[scaleChoice.value()](size, max);
    scopeChoice.set(scope);
    largestText.textContent = max === null ? '' : strings.largest(max);
    const unknown = all.filter((file) => !parts(file)).length; // as the size of the repository, also of those not listed
    unknownText.textContent = unknown ? strings.unknownSizes(unknown) : '';
    empty.textContent = files.length ? '' : all.length ? strings.noChanges : strings.noFiles;

    list.className = `files ${view}`;
    list.classList.toggle('rated', isRated);
    list.dataset.view = view;
    list.style.setProperty('--step', `${step()}px`);
    const ruler = createRuler(getComputedStyle(list).font);
    const created = createRows(view, files, { extensions, value, ruler, rateOf: isRated && rateOf, rateText });
    rows = created.rows;
    list.replaceChildren(...created.groups);
    showSelection();
    showTouched();

    pointedLine.hidden = view !== 'bars';
    if (view !== 'bars') {
      bars = [];
      fit();
      list.removeAttribute('role');
      list.removeAttribute('aria-label');
      list.removeAttribute('aria-multiselectable');
      return;
    }
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', strings.fileList);
    list.setAttribute('aria-multiselectable', 'true');
    bars = files.map((file) => ({ indent: indentOf(file), value: value(parts(file)?.at(-1).to ?? 0) }));
    fit();
    room.textContent = '0'.repeat(Math.max(0, ...files.map((file) => ruler.columns(nameText(file) + (isRated ? `  ${rateText(file)}` : '')))));
    if (before !== undefined) point(files.findIndex((file) => file.path === before));
  }

  function pointAt(index) {
    point(index);
    if (index >= 0) onPoint();
  }

  // ---- Pointing at a bar. When keys scroll the list, the bars move under a resting pointer, and the
  // browser reports that too; until the pointer itself moves, it does not count.

  let byKeys = false;
  const pointFrom = (event) => pointAt(rows.indexOf(event.target.closest('.file')));
  list.addEventListener('pointerover', (event) => { if (!byKeys) pointFrom(event); });
  list.addEventListener('pointermove', (event) => {
    if (byKeys) pointFrom(event);
    byKeys = false;
  });
  list.addEventListener('pointerdown', (event) => {
    byKeys = false;
    pointFrom(event);
  });
  list.addEventListener('wheel', () => { byKeys = false; }, { passive: true });
  list.addEventListener('pointerleave', (event) => {
    setSpare(0);
    if (event.pointerType !== 'touch') point(-1); // a lifted finger also leaves; the name it asked for stays
  });

  // Scrolls no further than needed to see the whole row.
  function reveal(index) {
    byKeys = true;
    const height = step();
    const top = index * height;
    list.scrollTop = Math.min(top, Math.max(list.scrollTop, top + height - list.clientHeight));
  }

  list.addEventListener('keydown', (event) => {
    if (list.dataset.view !== 'bars' || !files.length || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (event.repeat || pointed < 0) return;
      pick(pointed);
      reveal(pointed); // the field may have covered it
      return;
    }
    const page = Math.max(1, Math.floor(list.clientHeight / step()) - 1);
    const steps = {
      ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -files.length, End: files.length,
    };
    if (!Object.hasOwn(steps, event.key)) return;
    event.preventDefault();
    const isJump = event.key === 'Home' || event.key === 'End';
    const first = Math.ceil(list.scrollTop / step()); // the first arrow points at the top of what is seen
    const target = pointed < 0 && !isJump ? first : pointed + steps[event.key];
    const index = Math.min(Math.max(target, 0), files.length - 1);
    pointAt(index);
    reveal(index);
  });

  function show(allFiles, versions, repo, title, details) {
    const comparison = versions.length > 1;
    const nextPlace = comparison ? `${repo} compare` : repo;
    layout();
    loading = false;
    status.textContent = notice;
    shown = { files: allFiles, comparison, versions: versions.map(({ sha }) => sha) };
    what.className = comparison ? 'what pair' : 'what';
    what.replaceChildren(...title);
    facts.replaceChildren(...details, largestText, unknownText, empty, legend);
    options.hidden = false;
    scopeChoice.element.hidden = !comparison;
    showFiles();
    if (place !== nextPlace) toTop();
    place = nextPlace;
  }

  const layout = () => { if (!list.isConnected) element.replaceChildren(header, marked.element, selection.element); };

  return {
    display,

    // Makes bars higher or lower by `change` px, 0 brings the default back. The bar that is pointed at, or
    // else the first one in sight, stays in its place.
    changeHeight(change) {
      if (viewChoice.value() !== 'bars') return;
      const index = pointed < 0 ? list.scrollTop / step() : pointed;
      const offset = index * step() - list.scrollTop;
      setHeight(change ? ROW.bars + change : HEIGHT.default);
      remember('height', ROW.bars);
      byKeys = true;
      list.scrollTop = index * step() - offset;
      onDisplay(display());
    },

    // The name of the version whose bar is pointed at: { subject, details }; null for none.
    showVersionName(name) {
      version = name;
      showName();
    },

    // Which commits changed which files; null when it is not known yet.
    setHistory(next) {
      history = next;
      if (shown && orderChoice.value() === 'frequency') showFiles();
    },

    // Lets the files with these paths stand out; null for none.
    mark(paths) {
      touched = paths;
      showTouched();
    },

    // Files stay picked for as long as the repository is the same.
    setRepo(repo) {
      if (repo !== selectedIn) selection.clear();
      selectedIn = repo;
    },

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
      show(files, [version], repo, [visible(version.subject)], [
        el('span', { class: 'mono' }, shortSha(version.sha)),
        el('span', {}, formatDate(new Date(version.time * 1000))),
        el('span', {}, visible(version.author)),
        el('span', {}, strings.files(files.length)),
        el('span', {}, strings.repoSize([totalSize(files, 'size')])),
      ]);
    },

    showComparison(repo, older, newer, files) {
      const side = (version) => el('span', { class: 'side' },
        el('span', { class: 'mono' }, shortSha(version.sha)),
        el('span', { class: 'subject' }, visible(version.subject)));
      const total = (status) => files.filter((file) => file.status === status).length;
      show(files, [newer, older], repo, [side(older), el('span', {}, '→'), side(newer)], [
        el('span', { class: 'added' }, strings.added(total('added'))),
        el('span', { class: 'removed' }, strings.removed(total('removed'))),
        el('span', { class: 'changed' }, strings.changed(total('changed'))),
        el('span', {}, strings.repoSize([
          totalSize(files.filter((file) => file.status !== 'added'), 'fromSize'),
          totalSize(files.filter((file) => file.status !== 'removed'), 'toSize'),
        ])),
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
      selection.element.hidden = true;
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
