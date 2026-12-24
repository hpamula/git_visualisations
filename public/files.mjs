// The main view: a header, and the list of files in one of two views, in one of two scales.
import { choice, el, followPresses, visible } from './dom.mjs';
import { compareGroups, sideColors } from './compare.mjs';
import { colorOf, EXTENSION_COLORS } from './extensions.mjs';
import { createRows, createRuler, factsOf, GUTTER, indentOf, nameOf, nameText, ROW } from './rows.mjs';
import { barsOf, largest, orders, scales, unit } from './scale.mjs';
import { placeSquares, withMarks } from './marks.mjs';
import { createSelection } from './selection.mjs';
import { formatDate, strings } from './strings.mjs';
import { shortSha } from './versions.mjs';

const NAME_HEIGHT = 20; // px of a frame around a name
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

// A switch in the header whose choice is remembered.
function rememberedChoice(name, caption, options, onPick, byDefault = Object.keys(options)[0]) {
  const saved = recall(name);
  let picked = Object.hasOwn(options, saved) ? saved : byDefault;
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

// The size of whole versions together: { bytes, isComplete }.
function totalSize(sides) {
  const sizes = sides.flatMap(({ files }) => files.map(({ size }) => size));
  return { bytes: sizes.reduce((sum, size) => sum + size, 0), isComplete: !sizes.includes(null) };
}

// `onDisplay` is told about every change of the view, the scale and the height of bars, `onPoint` when the
// pointer or a key comes to a file. `onFiles` gets the paths whose commits are of interest: of the file that
// is pointed at, or else of those picked. `historyOf` tells which commits of a repository changed which files,
// null when it is not known yet.
export function createView(element, { onDisplay, onPoint, onFiles, historyOf }) {
  let shown = null; // { files, sides, kind } on the screen, see show()
  let isRated = false; // whether rows have the second bar, with the frequency of changes
  let touched = null; // paths changed by the version that is pointed at
  let files = []; // those of them that are in the list
  let rows = []; // their elements
  let bars = []; // of each file, see barsOf()
  let max = null; // the largest size in the list
  let pointed = -1; // index of the file whose name is in the header
  let version = null; // { subject, details, names } of the version that is pointed at; goes before the file
  let extensions = [];
  const scopes = { commits: 'changes', groups: 'all' }; // by the kind of what is shown
  let place = null; // what the scroll position belongs to
  let selectedIn = null; // the place that the picked files are from, see setPlace()
  let notice = '';
  let loading = false;

  const what = el('div', { class: 'what' });
  const status = el('span', { class: 'status', role: 'status', 'data-room': strings.loading });
  const scopeChoice = choice(strings.scope, Object.entries(strings.scopes), (value) => {
    scopes[shown.kind] = value;
    showFiles();
    toTop();
  });
  const viewChoice = rememberedChoice('view', strings.view, strings.views, () => {
    const row = list.scrollTop / step();
    showFiles();
    list.scrollTop = row * step(); // the same files stay in sight
    onDisplay(display());
  }, 'bars');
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
  const progress = el('div', { class: 'progress', hidden: '' });
  const list = el('div', {
    class: 'files', tabindex: '0', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': strings.fileList,
  });
  const marked = withMarks(list);

  // From one row to the next, in px. A row has a slot for every bar, see barsOf().
  const slots = () => (shown?.kind === 'version' ? 1 : 2) * (isRated ? 2 : 1);
  const step = () => slots() * ROW[list.dataset.view] + (slots() > 1 && list.dataset.view === 'bars' ? 2 : 0);

  function showStep() {
    list.style.setProperty('--step', `${step()}px`);
    placeSquares(list, list.dataset.view === 'bars' ? slots() * ROW.bars - 1 : NAME_HEIGHT);
  }

  const countsOf = (file, { side }) => {
    const { repo, version } = shown.sides[side];
    return historyOf(repo.id).counts(version.sha, file.path);
  };
  const shareOf = ({ changed, existed }) => (existed ? changed / existed : 0);
  const copiesOf = (file) => file.copies ?? [{ side: 0, group: 1 }];
  // Of one copy, or else the highest one of all.
  const rateOf = (file, copy) => Math.max(...(copy ? [copy] : copiesOf(file)).map((one) => shareOf(countsOf(file, one))));
  const rateText = (file, copies = copiesOf(file)) =>
    strings.rate(copies.map((copy) => ({ group: copy.group, ...countsOf(file, copy) })));
  const factsText = (file) => factsOf(file, isRated ? rateText : undefined);
  // The texts below the name of a file, one for every other slot of its row.
  function linesOf(file) {
    if (!isRated) return file.copies ? [factsOf(file)] : [];
    if (!file.copies) return [rateText(file)];
    const rates = [1, 2].map((group) => file.copies.filter((copy) => copy.group === group))
      .map((copies) => (copies.length ? rateText(file, copies) : ''));
    return [factsOf(file), ...rates];
  }
  const inOrder = (all) => orders[isRated || orderChoice.value() !== 'frequency' ? orderChoice.value() : 'directories'](all, rateOf);

  function setHeight(height) {
    ROW.bars = Math.min(Math.max(height, HEIGHT.min), HEIGHT.max);
    list.style.setProperty('--row', `${ROW.bars}px`);
    if (list.dataset.view) showStep();
  }
  setHeight(Number(recall('height')) || HEIGHT.default);

  function showName() {
    const file = files[pointed];
    pointedName.className = version ? 'one-line' : '';
    pointedName.replaceChildren(...(version
      ? [el('span', { class: 'subject' }, version.subject), el('span', { class: 'size' }, `  ${[...version.details, ...version.names].join('  ')}`)]
      : file ? [...nameOf(file), el('span', { class: 'size' }, `  ${factsText(file)}`)] : []));
  }

  // Shows the name of a file in the header, lights its second square and turns its bar white; -1 for none.
  function point(index) {
    if (index === pointed) return;
    rows[pointed]?.removeAttribute('id');
    pointed = index;
    showName();
    tellFiles();
    list.removeAttribute('aria-activedescendant');
    if (index < 0) return;
    rows[index].id = 'pointed';
    list.setAttribute('aria-activedescendant', 'pointed');
  }

  const tellFiles = () => onFiles(pointed < 0 ? selection.paths() : [files[pointed].path]);

  // Bars of files changed by the version that is pointed at turn white.
  function showTouched() {
    const places = [];
    files.forEach((file, index) => {
      const isTouched = touched !== null && touched.has(file.path);
      rows[index].classList.toggle('touched', isTouched);
      if (isTouched) places.push(index / files.length);
    });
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
      rows[index].setAttribute('aria-selected', String(isPicked));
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

  // Sizes and rates have a unit each. Rates are always drawn in a linear scale.
  function fit() {
    const indents = files.map((file) => (list.dataset.view === 'bars' ? indentOf(file) : GUTTER));
    const share = (valueOf) => {
      const drawn = bars.flatMap((own, index) => own.map((bar) => ({ indent: indents[index], value: valueOf(bar) })));
      return `${unit(drawn, list.clientWidth)}px`;
    };
    list.style.setProperty('--unit', share(({ size }) => valueOf(size ?? 0)));
    list.style.setProperty('--rate', share(({ rate }) => rate ?? 0));
  }
  const valueOf = (size) => scales[scaleChoice.value()](size, max);
  new ResizeObserver(fit).observe(list);

  function showFiles() {
    const { files: all, sides, kind } = shown;
    const scope = scopes[kind];
    const view = viewChoice.value();
    const before = files[pointed]?.path;
    point(-1);
    isRated = orderChoice.value() === 'frequency' && sides.every(({ repo }) => historyOf(repo.id));
    files = inOrder(scope === 'changes' ? all.filter((file) => file.status !== 'same') : all);
    max = largest(files);
    scopeChoice.set(scope);
    largestText.textContent = max === null ? '' : strings.largest(max);
    // As the size of the repository, also of those not listed.
    const unknown = all.filter((file) => (file.copies ?? [file]).some(({ size }) => size === null)).length;
    unknownText.textContent = unknown ? strings.unknownSizes(unknown) : '';
    empty.textContent = files.length ? '' : all.length ? strings.noChanges : strings.noFiles;

    list.className = `files ${view}`;
    list.classList.toggle('compared', kind !== 'version');
    list.dataset.view = view;
    showStep();
    const ruler = createRuler(getComputedStyle(list).font);
    const colors = sideColors(sides);
    bars = files.map((file) => barsOf(file, { color: colorOf(file.path, extensions), colors, rateOf: isRated && rateOf }));
    const created = createRows(view, files, { bars, value: valueOf, ruler, linesOf });
    rows = created.rows;
    list.replaceChildren(...created.groups);
    showSelection();
    showTouched();

    pointedLine.hidden = view !== 'bars';
    fit();
    if (view === 'bars') room.textContent = '0'.repeat(Math.max(0, ...files.map((file) => ruler.columns(nameText(file, isRated ? rateText : undefined)))));
    if (before !== undefined) point(files.findIndex((file) => file.path === before));
  }

  function pointAt(index) {
    point(index);
    if (index >= 0) onPoint();
  }

  // ---- Pointing at a file. When keys scroll the list, the bars move under a resting pointer, and the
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

  // With the keyboard, the lit square shows where the focus is, so some file always has it.
  const firstInSight = () => Math.min(Math.ceil(list.scrollTop / step()), files.length - 1);
  list.addEventListener('focus', (event) => {
    if (pointed >= 0 || !list.matches(':focus-visible') || selection.element.contains(event.relatedTarget)) return;
    byKeys = true;
    pointAt(firstInSight());
  });
  list.addEventListener('blur', (event) => { if (byKeys && event.relatedTarget) point(-1); });

  // Scrolls no further than needed to see the whole row.
  function reveal(index) {
    byKeys = true;
    const height = step();
    const top = index * height;
    list.scrollTop = Math.min(top, Math.max(list.scrollTop, top + height - list.clientHeight));
  }

  list.addEventListener('keydown', (event) => {
    if (!files.length || event.ctrlKey || event.altKey || event.metaKey) return;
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
    const target = pointed < 0 && !isJump ? firstInSight() : // the first arrow points at the top of what is seen
      pointed + steps[event.key];
    const index = Math.min(Math.max(target, 0), files.length - 1);
    pointAt(index);
    reveal(index);
  });

  // What stands for the colours: extensions, or the sides of a comparison.
  function showLegend() {
    const item = (color, text) => el('span', {}, el('span', { class: `part ${color}` }), text);
    const { sides, kind } = shown;
    if (kind !== 'version') {
      const colors = sideColors(sides);
      const name = ({ group, repo, version }) => (kind === 'groups' ? `${group}: ${visible(repo.name)}` : shortSha(version.sha));
      legend.replaceChildren(...sides.map((side, index) => item(colors[index], name(side))), item('muted', strings.allIdentical));
    } else {
      legend.replaceChildren(...(extensions.length ? [
        ...extensions.map((extension, index) => item(EXTENSION_COLORS[index], visible(strings.extension(extension)))),
        item('muted', strings.otherExtensions),
      ] : []));
    }
  }

  function titleOf(sides, kind) {
    if (kind === 'version') return [visible(sides[0].version.subject)];
    if (kind === 'groups') return [strings.groupsTitle]; // the legend names their members
    const [older, newer] = sides.map(({ version }) => el('span', { class: 'side' },
      el('span', { class: 'mono' }, shortSha(version.sha)),
      el('span', { class: 'subject' }, visible(version.subject))));
    return [older, el('span', {}, '→'), newer];
  }

  function detailsOf(files, sides, kind) {
    if (kind === 'version') {
      const [{ version }] = sides;
      return [
        el('span', { class: 'mono' }, shortSha(version.sha)),
        el('span', {}, formatDate(new Date(version.time * 1000))),
        el('span', {}, visible(version.author)),
        el('span', {}, strings.files(files.length)),
        el('span', {}, strings.repoSize([totalSize(sides)])),
      ];
    }
    const total = (status) => files.filter((file) => file.status === status).length;
    const isMany = kind === 'groups';
    return [
      el('span', { class: 'removed' }, isMany ? strings.onlyIn(1, total('removed')) : strings.removed(total('removed'))),
      el('span', { class: 'added' }, isMany ? strings.onlyIn(2, total('added')) : strings.added(total('added'))),
      el('span', { class: 'changed' }, isMany ? strings.different(total('changed')) : strings.changed(total('changed'))),
      el('span', {}, strings.same(total('same'))),
      el('span', {}, strings.repoSize([1, 2].map((group) => totalSize(sides.filter((side) => side.group === group))), isMany)),
    ];
  }

  const layout = () => { if (!list.isConnected) element.replaceChildren(progress, header, marked.element, selection.element); };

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
      marked.draw();
      onDisplay(display());
    },

    // The name of the version whose bar is pointed at: { subject, details, names }; null for none.
    showVersionName(name) {
      version = name;
      showName();
    },

    // To be called when historyOf() has something new to tell.
    historyChanged() {
      if (shown && orderChoice.value() === 'frequency') showFiles();
    },

    // Lets the files with these paths stand out; null for none.
    mark(paths) {
      touched = paths;
      showTouched();
    },

    // Files stay picked for as long as the place is the same: a repository, or groups of them.
    setPlace(name) {
      if (name !== selectedIn) selection.clear();
      selectedIn = name;
    },

    // The most popular extensions, from the first. Comes before the first list of files.
    setExtensions(ranked) {
      extensions = ranked;
    },

    // Shows one version, or two groups of them compared; group 1 comes first.
    // sides: [{ group: 1 | 2, repo: { id, name }, version, files: { path, id, size }[] }]
    show(sides) {
      const kind = sides.length === 1 ? 'version' : sides.every(({ repo }) => repo === sides[0].repo) ? 'commits' : 'groups';
      const nextPlace = kind === 'groups' ? kind : `${sides[0].repo.id} ${kind}`;
      layout();
      loading = false;
      progress.hidden = true;
      status.textContent = notice;
      let all = sides[0].files;
      if (kind !== 'version') {
        // The name of the repository goes with a file only where the group does not tell it.
        const nameless = sides.map(({ group }) => sides.filter((side) => side.group === group).length === 1);
        all = compareGroups(sides);
        for (const { copies } of all) for (const copy of copies) if (!nameless[copy.side]) copy.name = visible(sides[copy.side].repo.name);
      }
      shown = { files: all, sides, kind };
      what.className = kind === 'commits' ? 'what pair' : 'what';
      what.replaceChildren(...titleOf(sides, kind));
      showLegend();
      facts.replaceChildren(...detailsOf(all, sides, kind), largestText, unknownText, empty, legend);
      options.hidden = false;
      scopeChoice.element.hidden = kind === 'version';
      showFiles();
      if (place !== nextPlace) toTop();
      place = nextPlace;
    },

    // How far a comparison of groups has come; it may go on when files are already shown.
    showProgress(done, all) {
      progress.hidden = done === all;
      progress.style.setProperty('width', `${(done / all) * 100}%`);
      if (done < all) status.textContent = strings.comparing(done, all);
      else if (!loading) status.textContent = notice;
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
      progress.hidden = true;
      shown = null;
      place = null;
      status.textContent = text;
      what.replaceChildren();
      facts.replaceChildren();
      options.hidden = true;
      pointedLine.hidden = viewChoice.value() !== 'bars'; // it still names the versions that are pointed at
      room.textContent = '';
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
